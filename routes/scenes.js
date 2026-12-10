const express = require('express');
const pool = require('../config/db');
const { authenticate, authorize } = require('../middleware/auth');

const router = express.Router();

// ═══ 鼠标互动事件列表校验（新版: 一场景多条, POST/PUT 共用） ═══
// body.mouse_events 未提供返回 null; 提供则返回 {error} 或 行数组（全量替换）
async function parseMouseEventList(body, sceneGameId) {
  if (body.mouse_events === undefined) return null;
  const list = Array.isArray(body.mouse_events) ? body.mouse_events : [];
  if (list.length > 20) return { error: '鼠标互动事件最多 20 条' };
  const rows = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i] || {};
    const type = e.event_type;
    if (!['click', 'hold'].includes(type)) {
      return { error: `第 ${i + 1} 条鼠标互动的 event_type 仅支持 click / hold` };
    }
    const clampInt = (v, min, max, def) => {
      const n = parseInt(v);
      if (isNaN(n) || n < min) return def < min ? min : def;
      return n > max ? max : n;
    };
    let hold = parseFloat(e.hold_seconds);
    if (isNaN(hold) || hold < 0.5) hold = 0.5;
    else if (hold > 600) hold = 600;

    let failId = e.fail_scene_id ? parseInt(e.fail_scene_id) : null;
    if (failId) {
      // 失败场景必须存在, 且与本场景同游戏（避免跨游戏引用）
      const [rows2] = await pool.query('SELECT id, game_id FROM scenes WHERE id = ?', [failId]);
      if (rows2.length === 0) return { error: `第 ${i + 1} 条鼠标互动的失败跳转场景不存在` };
      if (sceneGameId && rows2[0].game_id && rows2[0].game_id !== sceneGameId) {
        return { error: `第 ${i + 1} 条鼠标互动的失败跳转场景属于其他游戏, 不能跨游戏引用` };
      }
    }
    let trig = parseFloat(e.trigger_second);
    if (isNaN(trig) || trig < 0) trig = 0;
    else if (trig > 36000) trig = 36000;

    rows.push([
      type,
      trig,
      clampInt(e.click_count, 1, 1000, 3),
      hold,
      clampInt(e.timer, 0, 36000, 0),
      failId,
      i  // sort_order = 数组顺序
    ]);
  }
  return rows;
}

// ═══ 鼠标互动字段校验（旧版单条, 兼容保留） ═══
// 返回 { error } 或 字段键值对字典
async function parseMouseFields(body, sceneGameId) {
  const t = body.mouse_event_type;
  if (t !== undefined && t !== null && t !== '' && !['click', 'hold'].includes(t)) {
    return { error: 'mouse_event_type 仅支持 click / hold' };
  }
  const out = {};
  if (t !== undefined) out.mouse_event_type = t || null;

  const intField = (key, min, max) => {
    if (body[key] === undefined) return null;
    const n = parseInt(body[key]);
    if (isNaN(n) || n < min) return { key, value: min };
    if (max !== undefined && n > max) return { key, value: max };
    return { key, value: n };
  };
  const trig = intField('mouse_trigger_second', 0, 36000);
  if (trig) out[trig.key] = trig.value;
  const clicks = intField('mouse_click_count', 1, 1000);
  if (clicks) out[clicks.key] = clicks.value;
  const timer = intField('mouse_timer', 0, 36000);
  if (timer) out[timer.key] = timer.value;

  if (body.mouse_hold_seconds !== undefined) {
    const h = parseFloat(body.mouse_hold_seconds);
    if (isNaN(h) || h < 0.5) out.mouse_hold_seconds = 0.5;
    else if (h > 600) out.mouse_hold_seconds = 600;
    else out.mouse_hold_seconds = h;
  }

  if (body.mouse_fail_scene_id !== undefined) {
    const fid = body.mouse_fail_scene_id ? parseInt(body.mouse_fail_scene_id) : null;
    if (fid) {
      // 失败场景必须存在，且与本场景同游戏（避免跨游戏引用）
      const [rows] = await pool.query('SELECT id, game_id FROM scenes WHERE id = ?', [fid]);
      if (rows.length === 0) return { error: '失败跳转场景不存在' };
      if (sceneGameId && rows[0].game_id && rows[0].game_id !== sceneGameId) {
        return { error: '失败跳转场景属于其他游戏，不能跨游戏引用' };
      }
      out.mouse_fail_scene_id = fid;
    } else {
      out.mouse_fail_scene_id = null;
    }
  }
  return out;
}

// 获取所有场景（管理用）
router.get('/', authenticate, authorize('admin', 'editor'), async (req, res) => {
  try {
    const gameId = req.query.game_id ? parseInt(req.query.game_id) : null;

    let whereClause = '';
    const params = [];
    if (gameId) {
      whereClause = ' WHERE s.game_id = ?';
      params.push(gameId);
    }

    const [rows] = await pool.query(`
      SELECT s.*, v.title AS video_title, v.file_path, v.duration,
             e.title AS ending_title,
             g.title AS game_title,
             (SELECT COUNT(*) FROM choices c WHERE c.scene_id = s.id) AS choice_count,
             (SELECT COUNT(*) FROM choices c WHERE c.scene_id = s.id AND c.is_auto_jump = 1) AS auto_jump_count
      FROM scenes s
      LEFT JOIN videos v ON s.video_id = v.id
      LEFT JOIN endings e ON s.ending_id = e.id
      LEFT JOIN games g ON s.game_id = g.id
      ${whereClause}
      ORDER BY s.sort_order ASC
    `, params);
    res.json({ scenes: rows });
  } catch (err) {
    console.error('[Scenes] 获取失败:', err);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

// 获取单个场景详情（含选择项和好感规则）
router.get('/:id', authenticate, async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT s.*, v.title AS video_title, v.file_path, v.duration, v.mime_type,
             e.title AS ending_title, e.type AS ending_type
      FROM scenes s
      LEFT JOIN videos v ON s.video_id = v.id
      LEFT JOIN endings e ON s.ending_id = e.id
      WHERE s.id = ?
    `, [req.params.id]);

    if (rows.length === 0) return res.status(404).json({ error: '场景不存在' });

    const scene = rows[0];

    // 鼠标互动事件列表（按触发秒排序）
    const [mEvents] = await pool.query(
      'SELECT id, event_type, trigger_second, click_count, hold_seconds, timer, fail_scene_id, sort_order FROM scene_mouse_events WHERE scene_id = ? ORDER BY trigger_second, sort_order, id',
      [scene.id]);
    scene.mouse_events = mEvents;

    // 获取选择项
    const [choices] = await pool.query(`
      SELECT c.*, ns.title AS next_scene_title
      FROM choices c
      LEFT JOIN scenes ns ON c.next_scene_id = ns.id
      WHERE c.scene_id = ?
      ORDER BY c.sort_order ASC
    `, [scene.id]);

    // 获取每个选择的：好感度规则 + 条件
    for (const choice of choices) {
      const [affRules] = await pool.query(`
        SELECT ar.*, ch.name AS character_name, ch.color
        FROM affection_rules ar
        JOIN characters ch ON ar.character_id = ch.id
        WHERE ar.choice_id = ?
      `, [choice.id]);
      choice.affection_rules = affRules;

      const [conds] = await pool.query(`
        SELECT cd.*, ch.name AS character_name
        FROM conditions cd
        JOIN characters ch ON cd.character_id = ch.id
        WHERE cd.target_type = 'choice' AND cd.target_id = ?
      `, [choice.id]);
      choice.conditions = conds;
    }

    scene.choices = choices;
    res.json({ scene });
  } catch (err) {
    console.error('[Scenes] 获取详情失败:', err);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

// 创建场景
router.post('/', authenticate, authorize('admin', 'editor'), async (req, res) => {
  try {
    const { video_id, title, description, chapter, is_start, is_ending, ending_id, choice_timer, choice_delay, sort_order, game_id } = req.body;
    if (!video_id || !title) return res.status(400).json({ error: '视频ID和标题不能为空' });

    // 校验视频存在并取其 game_id
    const [vRows] = await pool.query('SELECT id, game_id FROM videos WHERE id = ?', [video_id]);
    if (vRows.length === 0) return res.status(400).json({ error: '视频不存在' });

    // 场景 game_id：优先用前端显式传入的，否则跟随视频归属
    let sceneGameId = game_id !== undefined ? (game_id ? parseInt(game_id) : null) : vRows[0].game_id;
    // 若显式指定了 game_id 且视频也有 game_id，必须一致（避免跨游戏引用）
    if (game_id !== undefined && vRows[0].game_id && sceneGameId && sceneGameId !== vRows[0].game_id) {
      return res.status(400).json({ error: `场景 game_id(${sceneGameId}) 与视频归属 game_id(${vRows[0].game_id}) 不一致` });
    }

    // 如果设为起始场景，先清除同游戏下的其他起始场景（避免不同游戏互相覆盖）
    if (is_start) {
      if (sceneGameId) {
        await pool.query('UPDATE scenes SET is_start = 0 WHERE game_id = ?', [sceneGameId]);
      } else {
        await pool.query('UPDATE scenes SET is_start = 0 WHERE game_id IS NULL');
      }
    }

    // 鼠标互动字段（类型/触发秒/点击次数/按住秒数/限时/失败场景）
    const mouse = await parseMouseFields(req.body, sceneGameId);
    if (mouse.error) return res.status(400).json({ error: mouse.error });

    // 新版鼠标互动事件列表（一场景多条）
    const mEvents = await parseMouseEventList(req.body, sceneGameId);
    if (mEvents && mEvents.error) return res.status(400).json({ error: mEvents.error });

    const [result] = await pool.query(
      `INSERT INTO scenes (video_id, title, title_i18n, description, chapter, is_start, is_ending, ending_id, choice_timer, choice_delay, sort_order, game_id,
        mouse_event_type, mouse_trigger_second, mouse_click_count, mouse_hold_seconds, mouse_timer, mouse_fail_scene_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [video_id, title, req.body.title_i18n || null, description || '', chapter || null, is_start ? 1 : 0, is_ending ? 1 : 0,
       ending_id || null, choice_timer || 10, choice_delay || 0, sort_order || 0, sceneGameId,
       mouse.mouse_event_type || null, mouse.mouse_trigger_second || 0, mouse.mouse_click_count || 3,
       mouse.mouse_hold_seconds || 2, mouse.mouse_timer || 0, mouse.mouse_fail_scene_id || null]
    );
    const newSceneId = result.insertId;

    // 写入鼠标互动事件列表
    if (mEvents) {
      for (const row of mEvents) {
        await pool.query(
          `INSERT INTO scene_mouse_events (scene_id, event_type, trigger_second, click_count, hold_seconds, timer, fail_scene_id, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [newSceneId, ...row]);
      }
    }
    res.status(201).json({ message: '场景创建成功', scene: { id: result.insertId, title } });
  } catch (err) {
    console.error('[Scenes] 创建失败:', err);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

// 更新场景
router.put('/:id', authenticate, authorize('admin', 'editor'), async (req, res) => {
  try {
    const { video_id, title, description, chapter, is_start, is_ending, ending_id, choice_timer, choice_delay, sort_order, game_id } = req.body;

    // 取当前场景（用于比对 game_id 和 is_start 清除范围）
    const [sRows] = await pool.query('SELECT id, game_id, video_id FROM scenes WHERE id = ?', [req.params.id]);
    if (sRows.length === 0) return res.status(404).json({ error: '场景不存在' });
    const curScene = sRows[0];

    // 计算目标 game_id：
    // - 若传了 game_id，用传入值
    // - 若传了 video_id（换视频），跟随新视频的 game_id
    // - 否则保持当前值
    let sceneGameId = curScene.game_id;
    let needUpdateGameId = false;
    // game_id 是否发生变化（用于兜底清除原 video_id）
    let gameIdChanged = false;

    if (game_id !== undefined) {
      const newGameId = game_id ? parseInt(game_id) : null;
      if (newGameId !== curScene.game_id) {
        gameIdChanged = true;
      }
      sceneGameId = newGameId;
      needUpdateGameId = true;
    }

    // 若更换视频：校验视频存在，且 game_id 与场景 game_id 一致
    if (video_id !== undefined) {
      const [vRows] = await pool.query('SELECT id, game_id FROM videos WHERE id = ?', [video_id]);
      if (vRows.length === 0) return res.status(400).json({ error: '视频不存在' });
      // 场景 game_id 与视频 game_id 必须一致（都为空或相等）
      if (sceneGameId && vRows[0].game_id && vRows[0].game_id !== sceneGameId) {
        return res.status(400).json({ error: `视频归属于其他游戏（game_id=${vRows[0].game_id}），不能跨游戏引用` });
      }
      // 场景 game_id 为空时跟随视频
      if (!sceneGameId && vRows[0].game_id) {
        sceneGameId = vRows[0].game_id;
        needUpdateGameId = true;
      }
    } else if (gameIdChanged && curScene.video_id) {
      // 兜底：game_id 变化但未传 video_id，原视频已不属于新游戏，主动清除 video_id
      // 前端已在确认框后清除，这里防止绕过前端直接调 API
      console.log(`[Scenes] #${req.params.id} game_id 变更(${curScene.game_id}→${sceneGameId})，将清除原 video_id=${curScene.video_id}`);
    }

    if (is_start) {
      // 仅清除同游戏下的其他起始场景
      if (sceneGameId) {
        await pool.query('UPDATE scenes SET is_start = 0 WHERE id != ? AND game_id = ?', [req.params.id, sceneGameId]);
      } else {
        await pool.query('UPDATE scenes SET is_start = 0 WHERE id != ? AND game_id IS NULL', [req.params.id]);
      }
    }

    const fields = [];
    const values = [];
    if (video_id !== undefined) {
      fields.push('video_id = ?'); values.push(video_id);
    } else if (gameIdChanged && curScene.video_id) {
      // 兜底：game_id 变化但未传 video_id，清除原 video_id（原视频已不属于新游戏）
      fields.push('video_id = ?'); values.push(null);
    }
    if (needUpdateGameId) { fields.push('game_id = ?'); values.push(sceneGameId); }
    if (title !== undefined) { fields.push('title = ?'); values.push(title); }
    if (description !== undefined) { fields.push('description = ?'); values.push(description); }
    if (chapter !== undefined) { fields.push('chapter = ?'); values.push(chapter); }
    if (is_start !== undefined) { fields.push('is_start = ?'); values.push(is_start ? 1 : 0); }
    if (is_ending !== undefined) { fields.push('is_ending = ?'); values.push(is_ending ? 1 : 0); }
    if (ending_id !== undefined) { fields.push('ending_id = ?'); values.push(ending_id); }
    if (choice_timer !== undefined) { fields.push('choice_timer = ?'); values.push(choice_timer); }
    if (choice_delay !== undefined) { fields.push('choice_delay = ?'); values.push(parseInt(choice_delay)); }
    if (sort_order !== undefined) { fields.push('sort_order = ?'); values.push(parseInt(sort_order)); }

    // 鼠标互动字段（!== undefined 才更新, 未传不动）
    const mouse = await parseMouseFields(req.body, sceneGameId);
    if (mouse.error) return res.status(400).json({ error: mouse.error });
    for (const [k, v] of Object.entries(mouse)) {
      fields.push(`${k} = ?`);
      values.push(v);
    }

    // 新版鼠标互动事件列表（一场景多条, 提供即全量替换）
    const mEvents = await parseMouseEventList(req.body, sceneGameId);
    if (mEvents && mEvents.error) return res.status(400).json({ error: mEvents.error });

    if (fields.length === 0 && !mEvents) return res.status(400).json({ error: '没有要更新的字段' });
    if (fields.length > 0) {
      values.push(req.params.id);
      await pool.query(`UPDATE scenes SET ${fields.join(', ')} WHERE id = ?`, values);
    }

    // 全量替换鼠标互动事件列表（先清后插）
    if (mEvents) {
      await pool.query('DELETE FROM scene_mouse_events WHERE scene_id = ?', [req.params.id]);
      for (const row of mEvents) {
        await pool.query(
          `INSERT INTO scene_mouse_events (scene_id, event_type, trigger_second, click_count, hold_seconds, timer, fail_scene_id, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [req.params.id, ...row]);
      }
    }
    res.json({ message: '场景更新成功' });
  } catch (err) {
    console.error('[Scenes] 更新失败:', err);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

// 删除场景
router.delete('/:id', authenticate, authorize('admin'), async (req, res) => {
  try {
    const [existing] = await pool.query('SELECT id FROM scenes WHERE id = ?', [req.params.id]);
    if (existing.length === 0) return res.status(404).json({ error: '场景不存在' });

    await pool.query('DELETE FROM conditions WHERE target_type = "choice" AND target_id IN (SELECT id FROM choices WHERE scene_id = ?)', [req.params.id]);
    await pool.query('DELETE FROM affection_rules WHERE choice_id IN (SELECT id FROM choices WHERE scene_id = ?)', [req.params.id]);
    await pool.query('DELETE FROM choices WHERE scene_id = ?', [req.params.id]);
    await pool.query('DELETE FROM conditions WHERE target_type = "scene" AND target_id = ?', [req.params.id]);
    await pool.query('DELETE FROM scenes WHERE id = ?', [req.params.id]);

    res.json({ message: '场景及关联数据已删除' });
  } catch (err) {
    console.error('[Scenes] 删除失败:', err);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

module.exports = router;
