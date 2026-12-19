/**
 * 数据库自动初始化 - 互动影像游戏 plot_game
 */
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
require('dotenv').config();

async function initDatabase() {
  const dbConfig = {
    host: process.env.DB_HOST || '192.168.9.2',
    port: parseInt(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '123456',
    charset: 'utf8mb4',
    connectTimeout: 10000
  };
  const dbName = process.env.DB_NAME || 'plot_game';
  const adminUser = process.env.ADMIN_USERNAME || 'admin';
  const adminPass = process.env.ADMIN_PASSWORD || 'admin123';

  let conn;
  try {
    conn = await mysql.createConnection(dbConfig);
    console.log('[InitDB] MySQL 连接成功');

    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`USE \`${dbName}\``);
    console.log('[InitDB] 数据库已就绪:', dbName);

    // ============ 1. 用户表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(50) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        nickname VARCHAR(100) DEFAULT NULL,
        avatar VARCHAR(500) DEFAULT NULL,
        role ENUM('admin', 'editor', 'player') NOT NULL DEFAULT 'player',
        gender ENUM('male','female','other') DEFAULT NULL COMMENT '性别',
        age TINYINT UNSIGNED DEFAULT NULL COMMENT '年龄',
        preferences VARCHAR(500) DEFAULT NULL COMMENT '喜好标签',
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB
    `);

    // ============ 2. 角色表 (女主角) ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS characters (
        id INT AUTO_INCREMENT PRIMARY KEY,
        game_id INT NOT NULL COMMENT '归属游戏',
        name VARCHAR(100) NOT NULL,
        avatar VARCHAR(500) DEFAULT NULL,
        avatar_pic VARCHAR(500) DEFAULT NULL COMMENT '角色立绘/展示图',
        description TEXT,
        personality VARCHAR(255) COMMENT '性格标签',
        color VARCHAR(7) DEFAULT '#e91e63' COMMENT '主题色',
        sort_order INT DEFAULT 0,
        is_hidden TINYINT(1) DEFAULT 0 COMMENT '隐藏角色',
        is_protagonist TINYINT(1) DEFAULT 0 COMMENT '主角(每游戏唯一, 玩家开局命名替换其对白说话人)',
        voice_actor VARCHAR(100) DEFAULT NULL,
        birthday VARCHAR(50) DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);

    // 旧库迁移：characters 补 game_id（关联游戏, 级联删除）+ dialogues/dialogue_library 补 character_id
    await migrateCharacterColumns(conn, dbName);

    // ============ 3. 结局表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS endings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        title_i18n TEXT DEFAULT NULL COMMENT '多语言标题 JSON',
        description TEXT,
        image VARCHAR(500) DEFAULT NULL,
        type ENUM('perfect', 'good', 'normal', 'bad', 'hidden') DEFAULT 'normal',
        character_id INT DEFAULT NULL COMMENT '关联角色',
        unlock_condition TEXT COMMENT '解锁条件描述',
        sort_order INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE SET NULL
      ) ENGINE=InnoDB
    `);

    // ============ 4. 游戏表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS games (
        id INT AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        title_i18n TEXT DEFAULT NULL COMMENT '多语言标题 JSON',
        cover_image VARCHAR(500) DEFAULT NULL COMMENT '封面图路径',
        description TEXT COMMENT '游戏描述',
        description_i18n TEXT DEFAULT NULL COMMENT '多语言描述 JSON',
        category VARCHAR(100) DEFAULT NULL COMMENT '分类标签',
        sort_order INT DEFAULT 0,
        is_published TINYINT(1) DEFAULT 1,
        intro_tail_seconds INT DEFAULT 3 COMMENT '开场页封面视频播完后循环播放的尾段秒数，0=整段循环',
        menu_position VARCHAR(20) DEFAULT 'center' COMMENT '开场开始菜单显示位置',
        mouse_hint_icon VARCHAR(500) DEFAULT NULL COMMENT '鼠标互动提示图标(自定义图片,空=默认光标箭头)',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB
    `);

    // ============ 4.5 选项主题表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS choice_themes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(50) NOT NULL COMMENT '主题名称',
        description VARCHAR(200) DEFAULT NULL COMMENT '主题描述',
        style_config TEXT NOT NULL COMMENT '样式JSON: button_bg/border/text, hover_bg/border, number_color, paid_*, cost_*, radius',
        is_preset TINYINT(1) DEFAULT 0 COMMENT '是否预设主题(不可删)',
        sort_order INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB
    `);

    // ============ 5. 视频表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS videos (
        id INT AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        title_i18n TEXT DEFAULT NULL COMMENT '多语言标题 JSON',
        description TEXT,
        filename VARCHAR(500) NOT NULL,
        file_path VARCHAR(500) NOT NULL,
        file_size BIGINT DEFAULT 0,
        mime_type VARCHAR(100) DEFAULT 'video/mp4',
        transcode_status VARCHAR(20) DEFAULT 'none' COMMENT 'none|queued|transcoding|done|failed',
        duration FLOAT DEFAULT 0,
        thumbnail VARCHAR(500) DEFAULT NULL,
        uploaded_by INT DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB
    `);

    // ============ 6. 场景表 (剧情节点) ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS scenes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        video_id INT NOT NULL,
        title VARCHAR(255) NOT NULL,
        title_i18n TEXT DEFAULT NULL COMMENT '多语言标题 JSON',
        description TEXT,
        chapter VARCHAR(50) DEFAULT NULL COMMENT '章节名 (第1章/第2章...)',
        is_start TINYINT(1) DEFAULT 0 COMMENT '是否初始场景',
        is_ending TINYINT(1) DEFAULT 0 COMMENT '是否结局场景',
        ending_id INT DEFAULT NULL COMMENT '若为结局,关联结局ID',
        choice_timer INT DEFAULT 10 COMMENT '选择倒计时(秒),0=不限时',
        choice_delay INT DEFAULT 0 COMMENT '选项弹出延迟(秒),0=视频结束时',
        mouse_event_type VARCHAR(10) DEFAULT NULL COMMENT '鼠标互动: click=点击N次 hold=按住N秒 NULL=无',
        mouse_trigger_second INT DEFAULT 0 COMMENT '视频第几秒触发鼠标互动',
        mouse_click_count INT DEFAULT 3 COMMENT '点击模式:需要点击次数',
        mouse_hold_seconds DECIMAL(5,2) DEFAULT 2 COMMENT '按住模式:需连续按住秒数',
        mouse_timer INT DEFAULT 0 COMMENT '鼠标互动判定限时(秒),0=不限时',
        mouse_fail_scene_id INT DEFAULT NULL COMMENT '未完成鼠标互动时跳转的失败场景',
        sort_order INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
        FOREIGN KEY (ending_id) REFERENCES endings(id) ON DELETE SET NULL
      ) ENGINE=InnoDB
    `);

    // ============ 6.1 场景鼠标互动事件表（一场景可配多个, 按触发秒依次执行） ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS scene_mouse_events (
        id INT AUTO_INCREMENT PRIMARY KEY,
        scene_id INT NOT NULL,
        event_type ENUM('click','hold') NOT NULL DEFAULT 'click' COMMENT 'click=点击N次 hold=按住N秒',
        trigger_second DECIMAL(6,2) DEFAULT 0 COMMENT '视频第几秒触发(支持0.5步进)',
        click_count INT DEFAULT 3 COMMENT '点击模式:需要点击次数',
        hold_seconds DECIMAL(5,2) DEFAULT 2 COMMENT '按住模式:需连续按住秒数',
        timer INT DEFAULT 0 COMMENT '判定限时(秒),0=不限时',
        fail_scene_id INT DEFAULT NULL COMMENT '超时未完成跳转的失败场景',
        sort_order INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE CASCADE,
        FOREIGN KEY (fail_scene_id) REFERENCES scenes(id) ON DELETE SET NULL
      ) ENGINE=InnoDB
    `);

    // ============ 7. 选择项表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS choices (
        id INT AUTO_INCREMENT PRIMARY KEY,
        scene_id INT NOT NULL,
        text VARCHAR(500) NOT NULL COMMENT '选项文本',
        text_i18n TEXT DEFAULT NULL COMMENT '多语言选项文本 JSON',
        next_scene_id INT DEFAULT NULL COMMENT '跳转目标场景(NULL=停留)',
        sort_order INT DEFAULT 0,
        timer_seconds INT DEFAULT 0 COMMENT '此项单独倒计时,0=使用场景默认',
        theme_id INT DEFAULT NULL COMMENT '选项主题ID(NULL=跟随游戏主题)',
        is_auto_jump TINYINT(1) DEFAULT 0 COMMENT '直接跳转:唯一选项时不弹选项卡,选项出现时刻自动执行',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE CASCADE,
        FOREIGN KEY (next_scene_id) REFERENCES scenes(id) ON DELETE SET NULL,
        FOREIGN KEY (theme_id) REFERENCES choice_themes(id) ON DELETE SET NULL
      ) ENGINE=InnoDB
    `);

    // ============ 8. 场景对白表 (树状: parent_id 父节点, choice_id 分支条件) ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS dialogues (
        id INT AUTO_INCREMENT PRIMARY KEY,
        scene_id INT NOT NULL,
        parent_id INT DEFAULT NULL COMMENT '父节点(NULL=根)',
        choice_id INT DEFAULT NULL COMMENT '兼容字段(废弃)',
        node_type ENUM('line','option') NOT NULL DEFAULT 'line' COMMENT 'line=普通对白 option=对白选项(弹出子项供选择)',
        speaker VARCHAR(100) DEFAULT NULL COMMENT '说话人',
        text VARCHAR(1000) NOT NULL COMMENT '对白文本',
        text_i18n TEXT DEFAULT NULL COMMENT '多语言 JSON',
        show_time INT DEFAULT 0 COMMENT '在场景视频第几秒出现',
        duration INT DEFAULT 4 COMMENT '显示时长(秒)',
        sort_order INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE CASCADE,
        FOREIGN KEY (choice_id) REFERENCES choices(id) ON DELETE CASCADE,
        FOREIGN KEY (parent_id) REFERENCES dialogues(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);

    // ============ 8b. 对白库表 (按游戏预编辑的模板对白树, 场景可整棵导入) ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS dialogue_library (
        id INT AUTO_INCREMENT PRIMARY KEY,
        game_id INT NOT NULL,
        parent_id INT DEFAULT NULL COMMENT '父节点(NULL=根)',
        node_type ENUM('line','option') NOT NULL DEFAULT 'line' COMMENT 'line=对白 option=提问',
        speaker VARCHAR(100) DEFAULT NULL,
        text VARCHAR(1000) NOT NULL,
        text_i18n TEXT DEFAULT NULL,
        show_time INT DEFAULT 0 COMMENT '建议触发时间(秒),导入场景时填入',
        sort_order INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
        FOREIGN KEY (parent_id) REFERENCES dialogue_library(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);

    // ============ 8c. 游戏属性表 (每游戏自定义属性: 好感度/暴力值/信任值..., 对白选项可影响) ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS game_attributes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        game_id INT NOT NULL,
        attr_key VARCHAR(50) NOT NULL COMMENT '属性键(英文/拼音, 程序用)',
        name VARCHAR(100) NOT NULL COMMENT '显示名(如: 好感度)',
        default_value INT NOT NULL DEFAULT 0 COMMENT '初始值',
        sort_order INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_game_key (game_id, attr_key),
        FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);

    // ============ 8d. 对白选项属性影响表 (选项 → 属性 +-N) ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS dialogue_option_effects (
        id INT AUTO_INCREMENT PRIMARY KEY,
        dialogue_id INT NOT NULL COMMENT '对白选项条目(dialogues 表里选项节点)',
        attr_id INT NOT NULL COMMENT 'game_attributes.id',
        delta INT NOT NULL DEFAULT 0 COMMENT '影响值 +-N',
        FOREIGN KEY (dialogue_id) REFERENCES dialogues(id) ON DELETE CASCADE,
        FOREIGN KEY (attr_id) REFERENCES game_attributes(id) ON DELETE CASCADE,
        UNIQUE KEY uq_dialogue_attr (dialogue_id, attr_id)
      ) ENGINE=InnoDB
    `);

    // ============ 8. 好感度规则表 (选择 -> 角色好感变化) ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS affection_rules (
        id INT AUTO_INCREMENT PRIMARY KEY,
        choice_id INT NOT NULL,
        character_id INT NOT NULL,
        delta INT NOT NULL DEFAULT 0 COMMENT '好感度变化值 (正数+ 负数-)',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (choice_id) REFERENCES choices(id) ON DELETE CASCADE,
        FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
        UNIQUE KEY unique_choice_char (choice_id, character_id)
      ) ENGINE=InnoDB
    `);

    // ============ 9. 条件表 (解锁条件) ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS conditions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        target_type ENUM('choice', 'scene') NOT NULL,
        target_id INT NOT NULL,
        character_id INT NOT NULL COMMENT '关联角色',
        attr_name VARCHAR(50) NOT NULL DEFAULT 'affection' COMMENT '属性名(affection=好感度)',
        operator ENUM('>=', '<=', '>', '<', '=', '!=') NOT NULL DEFAULT '>=',
        value INT NOT NULL DEFAULT 0 COMMENT '阈值',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);

    // ============ 10. 存档表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS saves (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        slot INT NOT NULL DEFAULT 1 COMMENT '存档位 1-9',
        scene_id INT DEFAULT NULL COMMENT '当前场景',
        game_id INT DEFAULT NULL COMMENT '归属游戏',
        audio_label VARCHAR(100) DEFAULT NULL COMMENT '音轨选择',
        sub_label VARCHAR(100) DEFAULT NULL COMMENT '字幕选择',
        title VARCHAR(255) DEFAULT NULL COMMENT '存档标题',
        screenshot VARCHAR(500) DEFAULT NULL,
        play_time INT DEFAULT 0 COMMENT '已玩时间(秒)',
        history_json TEXT DEFAULT NULL COMMENT '场景历史栈JSON（供返回上一场景）',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE SET NULL,
        UNIQUE KEY unique_user_slot (user_id, slot)
      ) ENGINE=InnoDB
    `);

    // 旧库迁移：saves 表补充 history_json 字段
    try {
      const [hCol] = await conn.query(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='saves' AND COLUMN_NAME='history_json'",
        [dbName]
      );
      if (!hCol.length) {
        await conn.query("ALTER TABLE saves ADD COLUMN history_json TEXT DEFAULT NULL COMMENT '场景历史栈JSON（供返回上一场景）'");
        console.log('[InitDB] 已为 saves 表补充 history_json 字段');
      }
    } catch (e) { console.warn('[InitDB] saves.history_json 迁移失败 (可能已存在):', e.message); }

    // 旧库迁移：saves 表补充 attributes_json 字段（游戏属性值快照）
    try {
      const [aCol] = await conn.query(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='saves' AND COLUMN_NAME='attributes_json'",
        [dbName]
      );
      if (!aCol.length) {
        await conn.query("ALTER TABLE saves ADD COLUMN attributes_json TEXT DEFAULT NULL COMMENT '游戏属性值快照 JSON {attr_id: value}'");
        console.log('[InitDB] 已为 saves 表补充 attributes_json 字段');
      }
    } catch (e) { console.warn('[InitDB] saves.attributes_json 迁移失败 (可能已存在):', e.message); }

    // 旧库迁移：saves 表补充 player_name 字段（玩家角色命名, 属性栏展示随存档走）
    try {
      const [pnCol] = await conn.query(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='saves' AND COLUMN_NAME='player_name'",
        [dbName]
      );
      if (!pnCol.length) {
        await conn.query("ALTER TABLE saves ADD COLUMN player_name VARCHAR(24) DEFAULT NULL COMMENT '玩家角色命名'");
        console.log('[InitDB] 已为 saves 表补充 player_name 字段');
      }
    } catch (e) { console.warn('[InitDB] saves.player_name 迁移失败 (可能已存在):', e.message); }

    // ============ 11. 存档好感度快照 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS save_affection (
        id INT AUTO_INCREMENT PRIMARY KEY,
        save_id INT NOT NULL,
        character_id INT NOT NULL,
        value INT NOT NULL DEFAULT 0,
        FOREIGN KEY (save_id) REFERENCES saves(id) ON DELETE CASCADE,
        FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
        UNIQUE KEY unique_save_char (save_id, character_id)
      ) ENGINE=InnoDB
    `);

    // ============ 12. 结局收集表 (玩家解锁了哪些结局) ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS player_endings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        ending_id INT NOT NULL,
        unlocked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (ending_id) REFERENCES endings(id) ON DELETE CASCADE,
        UNIQUE KEY unique_player_ending (user_id, ending_id)
      ) ENGINE=InnoDB
    `);

    // ============ 13. 积分字段 (users.points) ============
    try {
      const [pCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='users' AND COLUMN_NAME='points'", [dbName]);
      if (pCols.length === 0) {
        await conn.query("ALTER TABLE users ADD COLUMN points INT DEFAULT 0 COMMENT '积分余额' AFTER role");
        console.log('[InitDB] 已为 users 表添加 points 字段');
      }
    } catch (e) { console.warn('[InitDB] 添加 points 字段失败 (可能已存在):', e.message); }

    // ============ 13b. choices 表添加 point_cost 字段 ============
    try {
      const [cCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='choices' AND COLUMN_NAME='point_cost'", [dbName]);
      if (cCols.length === 0) {
        await conn.query("ALTER TABLE choices ADD COLUMN point_cost INT DEFAULT 0 COMMENT '选择消耗积分' AFTER timer_seconds");
        console.log('[InitDB] 已为 choices 表添加 point_cost 字段');
      }
    } catch (e) { console.warn('[InitDB] 添加 point_cost 字段失败 (可能已存在):', e.message); }

    // ============ 13c. choices 表添加 theme_id 字段（选项级主题） ============
    try {
      const [cThemeCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='choices' AND COLUMN_NAME='theme_id'", [dbName]);
      if (cThemeCols.length === 0) {
        await conn.query("ALTER TABLE choices ADD COLUMN theme_id INT DEFAULT NULL COMMENT '选项主题ID(NULL=跟随游戏主题)' AFTER point_cost");
        await conn.query('ALTER TABLE choices ADD FOREIGN KEY (theme_id) REFERENCES choice_themes(id) ON DELETE SET NULL');
        console.log('[InitDB] 已为 choices 表添加 theme_id 字段');
      }
    } catch (e) { console.warn('[InitDB] 添加 theme_id 字段失败 (可能已存在):', e.message); }

    // ============ 13d. choices 表添加 is_auto_jump 字段（直接跳转） ============
    try {
      const [ajCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='choices' AND COLUMN_NAME='is_auto_jump'", [dbName]);
      if (ajCols.length === 0) {
        await conn.query("ALTER TABLE choices ADD COLUMN is_auto_jump TINYINT(1) DEFAULT 0 COMMENT '直接跳转:唯一选项时不弹选项卡,选项出现时刻自动执行' AFTER theme_id");
        console.log('[InitDB] 已为 choices 表添加 is_auto_jump 字段');
      }
    } catch (e) { console.warn('[InitDB] 添加 is_auto_jump 字段失败 (可能已存在):', e.message); }

    // ============ 14. 充值记录表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS recharge_records (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        amount DECIMAL(10,2) NOT NULL COMMENT '充值金额',
        points INT NOT NULL COMMENT '获得积分',
        payment_method VARCHAR(50) DEFAULT 'manual' COMMENT '支付方式',
        status ENUM('pending','completed','cancelled') DEFAULT 'completed',
        operator_id INT DEFAULT NULL COMMENT '操作管理员',
        remark VARCHAR(500) DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB
    `);

    // ============ 15. 积分流水表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS points_log (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        operator_id INT DEFAULT NULL COMMENT '操作管理员',
        points INT NOT NULL COMMENT '变动积分(正=获得,负=消费)',
        type ENUM('recharge','choice','admin','refund','prop','backtrack') NOT NULL,
        ref_id INT DEFAULT NULL COMMENT '关联ID(choice_id/recharge_id等)',
        dedup_key VARCHAR(32) AS (IF(type = 'choice', CONCAT('choice:', IFNULL(ref_id, 0)), NULL)) STORED COMMENT '幂等键(仅choice生成, 唯一约束防重复扣买断)',
        balance INT NOT NULL COMMENT '变动后余额',
        remark VARCHAR(255) DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_points_dedup (user_id, dedup_key),
        KEY idx_points_user_type_ref (user_id, type, ref_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB
    `);

    // 旧库迁移：points_log.type 枚举补充 'backtrack'（返回上一场景扣积分）
    try {
      const [plEnum] = await conn.query(
        "SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='points_log' AND COLUMN_NAME='type'",
        [dbName]
      );
      if (plEnum.length && !plEnum[0].COLUMN_TYPE.includes('backtrack')) {
        await conn.query("ALTER TABLE points_log MODIFY COLUMN type ENUM('recharge','choice','admin','refund','prop','backtrack') NOT NULL");
        console.log('[InitDB] 已为 points_log.type 枚举补充 backtrack 值');
      }
    } catch (e) { console.warn('[InitDB] points_log 枚举迁移失败 (可能已存在):', e.message); }

    // 旧库迁移：积分流水安全网 —— choice 幂等键唯一约束（DB 层防重复扣买断兜底）+ 查询索引（幂等检查/已购查询走索引, 避免全表扫描）
    try {
      // 历史数据清洗：早期版本道具扣费误标为 type='choice'（remark 前缀"使用道具:", ref_id 实为道具ID），
      // 污染 choice 空间（道具ID 与选项ID 冲突, 且会让用户"免费买断"恰好同ID的选项）——修正为 'prop'
      await conn.query("UPDATE points_log SET type = 'prop' WHERE type = 'choice' AND remark LIKE '使用道具:%'");
      const [dk] = await conn.query(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='points_log' AND COLUMN_NAME='dedup_key'",
        [dbName]);
      if (dk.length === 0) {
        await conn.query("ALTER TABLE points_log ADD COLUMN dedup_key VARCHAR(32) AS (IF(type = 'choice', CONCAT('choice:', IFNULL(ref_id, 0)), NULL)) STORED COMMENT '幂等键(仅choice生成)'");
        // 历史数据已有重复 choice 流水时唯一索引建不起来（提示人工处理, 不阻塞启动）
        const [dup] = await conn.query(
          "SELECT user_id, ref_id, COUNT(*) c FROM points_log WHERE type='choice' GROUP BY user_id, ref_id HAVING c > 1 LIMIT 3");
        if (dup.length > 0) {
          console.warn('[InitDB] points_log 存在重复 choice 流水, 唯一索引未创建, 请人工处理:', JSON.stringify(dup));
        } else {
          await conn.query("ALTER TABLE points_log ADD UNIQUE KEY uq_points_dedup (user_id, dedup_key)");
          console.log('[InitDB] 已为 points_log 添加 dedup_key 幂等键唯一约束');
        }
      }
      const [idx] = await conn.query(
        "SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=? AND TABLE_NAME='points_log' AND INDEX_NAME='idx_points_user_type_ref'",
        [dbName]);
      if (idx.length === 0) {
        await conn.query("ALTER TABLE points_log ADD INDEX idx_points_user_type_ref (user_id, type, ref_id)");
        console.log('[InitDB] 已为 points_log 添加查询索引 idx_points_user_type_ref');
      }
    } catch (e) { console.warn('[InitDB] points_log 安全网迁移失败:', e.message); }

    console.log('[InitDB] 15 张数据表(含积分体系)创建/确认完成');

    // ============ 16. 视频音轨表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS video_audios (
        id INT AUTO_INCREMENT PRIMARY KEY,
        video_id INT NOT NULL,
        language VARCHAR(20) NOT NULL COMMENT '语言代码 zh/en/ja/ko',
        label VARCHAR(100) NOT NULL COMMENT '显示标签',
        file_path VARCHAR(500) NOT NULL COMMENT '音轨源文件路径(.mp3/.m4a)',
        file_size BIGINT DEFAULT 0,
        is_default TINYINT(1) DEFAULT 0,
        hls_playlist_path VARCHAR(500) DEFAULT NULL COMMENT 'HLS 子播放列表 audio_xx.m3u8 路径',
        hls_status VARCHAR(20) DEFAULT 'none' COMMENT 'none|queued|transcoding|done|failed',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);

    // ============ 17. 视频字幕表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS video_subtitles (
        id INT AUTO_INCREMENT PRIMARY KEY,
        video_id INT NOT NULL,
        language VARCHAR(20) NOT NULL,
        label VARCHAR(100) NOT NULL,
        file_path VARCHAR(500) NOT NULL COMMENT '字幕源文件(.vtt)',
        file_size BIGINT DEFAULT 0,
        is_default TINYINT(1) DEFAULT 0,
        hls_playlist_path VARCHAR(500) DEFAULT NULL COMMENT 'HLS 字幕子播放列表 sub_xx.m3u8 路径',
        hls_status VARCHAR(20) DEFAULT 'none' COMMENT 'none|queued|transcoding|done|failed',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);

    console.log('[InitDB] 音轨/字幕表创建/确认完成');

    // ============ 18. 道具表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS props (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) NOT NULL COMMENT '道具名称',
        name_i18n JSON DEFAULT NULL COMMENT '多语言名称 {"en":"Egg","ja":"卵"}',
        type ENUM('effect','fantasy') NOT NULL DEFAULT 'effect' COMMENT 'effect=效果道具(动画) fantasy=幻想场景道具(播放视频)',
        icon VARCHAR(10) NOT NULL DEFAULT 'gift' COMMENT '道具图标(emoji)',
        animation VARCHAR(50) DEFAULT NULL COMMENT '效果动画类型 egg/flower/heart/star/tomato/confetti/firework/coin',
        video_id INT DEFAULT NULL COMMENT '幻想场景道具关联的视频',
        scene_id INT DEFAULT NULL COMMENT '绑定的场景(幻想场景道具在该场景才可用,NULL=通用)',
        point_cost INT NOT NULL DEFAULT 0 COMMENT '使用扣除积分',
        sort_order INT NOT NULL DEFAULT 0,
        is_published TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE SET NULL,
        FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);

    // ============ 19. 道具使用记录表 ============
    await conn.query(`
      CREATE TABLE IF NOT EXISTS prop_usages (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        prop_id INT NOT NULL,
        scene_id INT DEFAULT NULL COMMENT '使用时的场景',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (prop_id) REFERENCES props(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);
    console.log('[InitDB] 道具表创建/确认完成');

    // ============ 迁移: 为 videos 表添加 HLS 字段 ============
    try {
      const hlsCols = ['hls_master_path', 'hls_dir', 'hls_status'];
      for (const col of hlsCols) {
        const [ex] = await conn.query(
          "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='videos' AND COLUMN_NAME=?",
          [dbName, col]
        );
        if (ex.length === 0) {
          if (col === 'hls_master_path') {
            await conn.query("ALTER TABLE videos ADD COLUMN hls_master_path VARCHAR(500) DEFAULT NULL COMMENT 'HLS master.m3u8 路径' AFTER thumbnail");
          } else if (col === 'hls_dir') {
            await conn.query("ALTER TABLE videos ADD COLUMN hls_dir VARCHAR(500) DEFAULT NULL COMMENT 'HLS 切片目录' AFTER hls_master_path");
          } else if (col === 'hls_status') {
            await conn.query("ALTER TABLE videos ADD COLUMN hls_status VARCHAR(20) DEFAULT 'none' COMMENT 'none|queued|transcoding|done|failed' AFTER hls_dir");
          }
          console.log('[InitDB] 已为 videos 表添加 ' + col + ' 字段');
        }
      }
      // 旧表兼容：若 video_audios/video_subtitles 已存在但缺 hls 字段，补齐
      for (const tbl of ['video_audios', 'video_subtitles']) {
        for (const col of ['hls_playlist_path', 'hls_status']) {
          const [ex] = await conn.query(
            "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND COLUMN_NAME=?",
            [dbName, tbl, col]
          );
          if (ex.length === 0) {
            if (col === 'hls_playlist_path') {
              await conn.query(`ALTER TABLE ${tbl} ADD COLUMN hls_playlist_path VARCHAR(500) DEFAULT NULL COMMENT 'HLS 子播放列表路径' AFTER is_default`);
            } else {
              await conn.query(`ALTER TABLE ${tbl} ADD COLUMN hls_status VARCHAR(20) DEFAULT 'none' COMMENT 'none|queued|transcoding|done|failed' AFTER hls_playlist_path`);
            }
            console.log(`[InitDB] 已为 ${tbl} 表添加 ${col} 字段`);
          }
        }
      }
    } catch (e) {
      console.warn('[InitDB] 迁移 HLS 字段失败 (可能已存在):', e.message);
    }

    // ============ 迁移: 为 videos 和 scenes 添加 game_id 字段 ============
    try {
      // videos 表添加 game_id
      const [vCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='videos' AND COLUMN_NAME='game_id'", [dbName]);
      if (vCols.length === 0) {
        await conn.query('ALTER TABLE videos ADD COLUMN game_id INT DEFAULT NULL AFTER description');
        await conn.query('ALTER TABLE videos ADD FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE SET NULL');
        console.log('[InitDB] 已为 videos 表添加 game_id 字段');
      }
      // scenes 表添加 game_id
      const [sCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='scenes' AND COLUMN_NAME='game_id'", [dbName]);
      if (sCols.length === 0) {
        await conn.query('ALTER TABLE scenes ADD COLUMN game_id INT DEFAULT NULL AFTER description');
        await conn.query('ALTER TABLE scenes ADD FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE SET NULL');
        console.log('[InitDB] 已为 scenes 表添加 game_id 字段');
      }
      // saves 表添加 game_id
      const [svCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='saves' AND COLUMN_NAME='game_id'", [dbName]);
      if (svCols.length === 0) {
        await conn.query('ALTER TABLE saves ADD COLUMN game_id INT DEFAULT NULL AFTER scene_id');
        await conn.query('ALTER TABLE saves ADD FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE SET NULL');
        console.log('[InitDB] 已为 saves 表添加 game_id 字段');
      }
      // videos 表添加 category 字段（区分场景视频和封面视频）
      const [vCatCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='videos' AND COLUMN_NAME='category'", [dbName]);
      if (vCatCols.length === 0) {
        await conn.query("ALTER TABLE videos ADD COLUMN category ENUM('scene','cover') NOT NULL DEFAULT 'scene' COMMENT 'scene=游戏场景视频 cover=封面视频' AFTER game_id");
        console.log('[InitDB] 已为 videos 表添加 category 字段');
      }
      // games 表添加开场引导配置（封面尾段循环秒数 + 开始菜单位置）
      const [gTailCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='games' AND COLUMN_NAME='intro_tail_seconds'", [dbName]);
      if (gTailCols.length === 0) {
        await conn.query("ALTER TABLE games ADD COLUMN intro_tail_seconds INT DEFAULT 3 COMMENT '开场页封面视频播完后循环播放的尾段秒数，0=整段循环' AFTER is_published");
        console.log('[InitDB] 已为 games 表添加 intro_tail_seconds 字段');
      }
      const [gMenuCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='games' AND COLUMN_NAME='menu_position'", [dbName]);
      if (gMenuCols.length === 0) {
        await conn.query("ALTER TABLE games ADD COLUMN menu_position VARCHAR(20) DEFAULT 'center' COMMENT '开场开始菜单显示位置' AFTER intro_tail_seconds");
        console.log('[InitDB] 已为 games 表添加 menu_position 字段');
      }
      // games 表添加 cover_video_id 字段（关联封面视频）
      const [gCvCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='games' AND COLUMN_NAME='cover_video_id'", [dbName]);
      if (gCvCols.length === 0) {
        await conn.query("ALTER TABLE games ADD COLUMN cover_video_id INT DEFAULT NULL COMMENT '封面视频ID（优先于cover_image）' AFTER cover_image");
        await conn.query('ALTER TABLE games ADD FOREIGN KEY (cover_video_id) REFERENCES videos(id) ON DELETE SET NULL');
        console.log('[InitDB] 已为 games 表添加 cover_video_id 字段');
      }
      // games 表添加 theme_id 字段（关联选项主题）
      const [gThemeCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='games' AND COLUMN_NAME='theme_id'", [dbName]);
      if (gThemeCols.length === 0) {
        await conn.query("ALTER TABLE games ADD COLUMN theme_id INT DEFAULT NULL COMMENT '选项主题ID' AFTER menu_position");
        await conn.query('ALTER TABLE games ADD FOREIGN KEY (theme_id) REFERENCES choice_themes(id) ON DELETE SET NULL');
        console.log('[InitDB] 已为 games 表添加 theme_id 字段');
      }
      // games 表添加 mouse_hint_icon 字段（鼠标互动提示图标, 每游戏可配, 空=默认光标箭头）
      const [gMhiCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='games' AND COLUMN_NAME='mouse_hint_icon'", [dbName]);
      if (gMhiCols.length === 0) {
        await conn.query("ALTER TABLE games ADD COLUMN mouse_hint_icon VARCHAR(500) DEFAULT NULL COMMENT '鼠标互动提示图标(自定义图片,空=默认光标箭头)' AFTER menu_position");
        console.log('[InitDB] 已为 games 表添加 mouse_hint_icon 字段');
      }
      // props 表添加 scene_id（幻想场景道具绑定到具体场景）
      const [pCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='props' AND COLUMN_NAME='scene_id'", [dbName]);
      if (pCols.length === 0) {
        await conn.query('ALTER TABLE props ADD COLUMN scene_id INT DEFAULT NULL COMMENT "绑定的场景(幻想场景道具在该场景才可用,NULL=通用)" AFTER video_id');
        await conn.query('ALTER TABLE props ADD FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE CASCADE');
        console.log('[InitDB] 已为 props 表添加 scene_id 字段');
      }
    } catch (e) {
      console.warn('[InitDB] 迁移 game_id/scene_id 字段失败 (可能已存在):', e.message);
    }

    // ============ 迁移: 修正 props.type 枚举值（独立 try-catch，避免被前一步外键失败阻断） ============
    try {
      const [pTypeRows] = await conn.query("SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='props' AND COLUMN_NAME='type'", [dbName]);
      if (pTypeRows.length > 0 && !pTypeRows[0].COLUMN_TYPE.includes('fantasy')) {
        await conn.query("ALTER TABLE props MODIFY COLUMN type ENUM('effect','fantasy') NOT NULL DEFAULT 'effect' COMMENT 'effect=效果道具(动画) fantasy=幻想场景道具(播放视频)'");
        console.log('[InitDB] 已修正 props.type 枚举值（添加 fantasy）');
      }
    } catch (e) {
      console.warn('[InitDB] 修正 props.type 枚举值失败:', e.message);
    }

    // ============ 迁移: 修正 points_log.type 枚举值（添加 'prop' 用于道具消耗） ============
    try {
      const [plTypeRows] = await conn.query("SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='points_log' AND COLUMN_NAME='type'", [dbName]);
      if (plTypeRows.length > 0 && !plTypeRows[0].COLUMN_TYPE.includes('prop')) {
        await conn.query("ALTER TABLE points_log MODIFY COLUMN type ENUM('recharge','choice','admin','refund','prop') NOT NULL");
        console.log('[InitDB] 已修正 points_log.type 枚举值（添加 prop）');
      }
    } catch (e) {
      console.warn('[InitDB] 修正 points_log.type 枚举值失败:', e.message);
    }

    // ============ 迁移: 补齐旧表缺失字段（scenes.title_i18n / scenes.choice_delay / points_log.operator_id） ============
    try {
      // scenes.title_i18n（多语言标题）
      const [stCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='scenes' AND COLUMN_NAME='title_i18n'", [dbName]);
      if (stCols.length === 0) {
        await conn.query("ALTER TABLE scenes ADD COLUMN title_i18n TEXT DEFAULT NULL COMMENT '多语言标题 JSON' AFTER title");
        console.log('[InitDB] 已为 scenes 表添加 title_i18n 字段');
      }
      // scenes.choice_delay（选项弹出延迟）
      const [sdCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='scenes' AND COLUMN_NAME='choice_delay'", [dbName]);
      if (sdCols.length === 0) {
        await conn.query("ALTER TABLE scenes ADD COLUMN choice_delay INT DEFAULT 0 COMMENT '选项弹出延迟(秒),0=视频结束时' AFTER choice_timer");
        console.log('[InitDB] 已为 scenes 表添加 choice_delay 字段');
      }
      // points_log.operator_id（操作管理员）
      const [poCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='points_log' AND COLUMN_NAME='operator_id'", [dbName]);
      if (poCols.length === 0) {
        await conn.query("ALTER TABLE points_log ADD COLUMN operator_id INT DEFAULT NULL COMMENT '操作管理员' AFTER user_id");
        await conn.query("ALTER TABLE points_log ADD FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE SET NULL");
        console.log('[InitDB] 已为 points_log 表添加 operator_id 字段');
      }
      // scenes 鼠标互动字段（2026-12）
      const mouseCols = [
        ['mouse_event_type', "ALTER TABLE scenes ADD COLUMN mouse_event_type VARCHAR(10) DEFAULT NULL COMMENT '鼠标互动: click=点击N次 hold=按住N秒 NULL=无' AFTER choice_delay"],
        ['mouse_trigger_second', "ALTER TABLE scenes ADD COLUMN mouse_trigger_second INT DEFAULT 0 COMMENT '视频第几秒触发鼠标互动' AFTER mouse_event_type"],
        ['mouse_click_count', "ALTER TABLE scenes ADD COLUMN mouse_click_count INT DEFAULT 3 COMMENT '点击模式:需要点击次数' AFTER mouse_trigger_second"],
        ['mouse_hold_seconds', "ALTER TABLE scenes ADD COLUMN mouse_hold_seconds DECIMAL(5,2) DEFAULT 2 COMMENT '按住模式:需连续按住秒数' AFTER mouse_click_count"],
        ['mouse_timer', "ALTER TABLE scenes ADD COLUMN mouse_timer INT DEFAULT 0 COMMENT '鼠标互动判定限时(秒),0=不限时' AFTER mouse_hold_seconds"],
        ['mouse_fail_scene_id', "ALTER TABLE scenes ADD COLUMN mouse_fail_scene_id INT DEFAULT NULL COMMENT '未完成鼠标互动时跳转的失败场景' AFTER mouse_timer"]
      ];
      for (const [col, ddl] of mouseCols) {
        const [mcCols] = await conn.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='scenes' AND COLUMN_NAME=?", [dbName, col]);
        if (mcCols.length === 0) {
          await conn.query(ddl);
          console.log('[InitDB] 已为 scenes 表添加 ' + col + ' 字段');
        }
      }
      // 鼠标互动失败场景外键（自引用）
      const [mfkRows] = await conn.query("SELECT CONSTRAINT_NAME FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=? AND TABLE_NAME='scenes' AND CONSTRAINT_TYPE='FOREIGN KEY' AND CONSTRAINT_NAME='fk_scenes_mouse_fail'", [dbName]);
      if (mfkRows.length === 0) {
        try {
          await conn.query("ALTER TABLE scenes ADD CONSTRAINT fk_scenes_mouse_fail FOREIGN KEY (mouse_fail_scene_id) REFERENCES scenes(id) ON DELETE SET NULL");
          console.log('[InitDB] 已为 scenes 表添加 fk_scenes_mouse_fail 外键');
        } catch (e) {
          console.warn('[InitDB] fk_scenes_mouse_fail 外键创建失败(可忽略):', e.message);
        }
      }
      // 旧版单条鼠标互动配置 → scene_mouse_events 表迁移（仅新表为空时执行一次）
      // trigger_second 列若还是旧 INT 类型则升级为 DECIMAL(6,2)（支持 0.5 步进）
      const [tsCol] = await conn.query("SELECT DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='scene_mouse_events' AND COLUMN_NAME='trigger_second'", [dbName]);
      if (tsCol.length > 0 && tsCol[0].DATA_TYPE !== 'decimal') {
        await conn.query('ALTER TABLE scene_mouse_events MODIFY COLUMN trigger_second DECIMAL(6,2) DEFAULT 0');
        console.log('[InitDB] scene_mouse_events.trigger_second 已升级为 DECIMAL(6,2)');
      }
      const [meCount] = await conn.query('SELECT COUNT(*) AS cnt FROM scene_mouse_events');
      if (meCount[0].cnt === 0) {
        const [oldRows] = await conn.query(
          "SELECT id, mouse_event_type, mouse_trigger_second, mouse_click_count, mouse_hold_seconds, mouse_timer, mouse_fail_scene_id FROM scenes WHERE mouse_event_type IS NOT NULL");
        for (const r of oldRows) {
          await conn.query(
            `INSERT INTO scene_mouse_events (scene_id, event_type, trigger_second, click_count, hold_seconds, timer, fail_scene_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [r.id, r.mouse_event_type, r.mouse_trigger_second || 0, r.mouse_click_count || 3,
             parseFloat(r.mouse_hold_seconds) || 2, r.mouse_timer || 0, r.mouse_fail_scene_id || null]);
        }
        if (oldRows.length > 0) console.log('[InitDB] 已迁移 ' + oldRows.length + ' 条旧版单条鼠标互动配置到 scene_mouse_events 表');
      }
    } catch (e) {
      console.warn('[InitDB] 补齐旧表缺失字段失败 (可能已存在):', e.message);
    }

    // 创建默认管理员
    const [existing] = await conn.query('SELECT id FROM users WHERE username = ?', [adminUser]);
    if (existing.length === 0) {
      const passwordHash = await bcrypt.hash(adminPass, 10);
      await conn.query(
        'INSERT INTO users (username, password_hash, role, nickname) VALUES (?, ?, ?, ?)',
        [adminUser, passwordHash, 'admin', '系统管理员']
      );
      console.log('[InitDB] 默认管理员已创建');
      console.log('  ├─ 用户名:', adminUser);
      console.log('  └─ 密码:', adminPass);
    }

    // 插入初始角色数据（示例）— characters 有 game_id NOT NULL, 无归属游戏时跳过种子
    const [chars] = await conn.query('SELECT COUNT(*) AS cnt FROM characters');
    if (chars[0].cnt === 0) {
      const sampleCharacters = [
        ['林雨晴', '#ff6b9d', '温柔体贴的邻家女孩，大学时期的好友', '温柔/善良/害羞', 1],
        ['苏若雪', '#7c3aed', '冷艳高傲的公司总裁，冰山美人', '高冷/强势/优雅', 2],
        ['赵小曼', '#f59e0b', '活泼开朗的运动系学妹', '阳光/开朗/直率', 3],
        ['陈思涵', '#06b6d4', '神秘莫测的转校生，似乎藏着秘密', '神秘/聪慧/冷静', 4],
        ['周雅琪', '#ec4899', '知性优雅的咖啡店老板娘', '成熟/知性/温柔', 5],
        ['沈月', '#10b981', '古灵精怪的童年玩伴，乐团主唱', '活泼/叛逆/勇敢', 6]
      ];
      // 角色按游戏归属；取第一个游戏作为种子归属（无游戏时不插）
      let firstGameId = null;
      try {
        const [g0] = await conn.query('SELECT id FROM games ORDER BY id LIMIT 1');
        firstGameId = g0.length ? g0[0].id : null;
      } catch (e) { firstGameId = null; }
      if (firstGameId) {
        for (const ch of sampleCharacters) {
          await conn.query(
            'INSERT INTO characters (game_id, name, color, description, personality, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
            [firstGameId, ...ch]
          );
        }
        console.log('[InitDB] 初始角色数据已插入 (6位, 归属游戏#' + firstGameId + ')');
      } else {
        console.log('[InitDB] 跳过初始角色种子（尚无游戏）');
      }
    }

    // ============ 预设选项主题 ============
    const [themeCnt] = await conn.query('SELECT COUNT(*) AS cnt FROM choice_themes');
    if (themeCnt[0].cnt === 0) {
      const presetThemes = [
        { name: '暗夜紫', desc: '默认深色主题，紫色悬停', cfg: { button_bg: 'rgba(0,0,0,0.55)', button_border: 'rgba(255,255,255,0.15)', button_text: '#ffffff', hover_bg: 'rgba(139,92,246,0.4)', hover_border: '#8b5cf6', number_color: '#9ca3af', paid_bg: 'rgba(74,222,128,0.15)', paid_text: '#4ade80', paid_border: 'rgba(74,222,128,0.3)', cost_bg: 'rgba(251,191,36,0.15)', cost_text: '#fbbf24', cost_border: 'rgba(251,191,36,0.3)', radius: '8px' } },
        { name: '霓虹粉', desc: '赛博朋克风，粉色霓虹光', cfg: { button_bg: 'rgba(20,5,30,0.7)', button_border: 'rgba(236,72,153,0.4)', button_text: '#fce7f3', hover_bg: 'rgba(236,72,153,0.35)', hover_border: '#ec4899', number_color: '#f9a8d4', paid_bg: 'rgba(52,211,153,0.15)', paid_text: '#34d399', paid_border: 'rgba(52,211,153,0.3)', cost_bg: 'rgba(251,191,36,0.15)', cost_text: '#fbbf24', cost_border: 'rgba(251,191,36,0.3)', radius: '10px' } },
        { name: '翠绿森林', desc: '自然清新，翠绿点缀', cfg: { button_bg: 'rgba(5,20,10,0.65)', button_border: 'rgba(34,197,94,0.35)', button_text: '#d1fae5', hover_bg: 'rgba(34,197,94,0.3)', hover_border: '#22c55e', number_color: '#86efac', paid_bg: 'rgba(132,204,22,0.15)', paid_text: '#84cc16', paid_border: 'rgba(132,204,22,0.3)', cost_bg: 'rgba(250,204,21,0.15)', cost_text: '#facc15', cost_border: 'rgba(250,204,21,0.3)', radius: '8px' } },
        { name: '琥珀金辉', desc: '温暖奢华，金色光芒', cfg: { button_bg: 'rgba(25,15,5,0.7)', button_border: 'rgba(245,158,11,0.4)', button_text: '#fef3c7', hover_bg: 'rgba(245,158,11,0.3)', hover_border: '#f59e0b', number_color: '#fcd34d', paid_bg: 'rgba(132,204,22,0.15)', paid_text: '#84cc16', paid_border: 'rgba(132,204,22,0.3)', cost_bg: 'rgba(251,191,36,0.2)', cost_text: '#fbbf24', cost_border: 'rgba(251,191,36,0.4)', radius: '8px' } },
        { name: '深海蓝', desc: '沉静深邃，海洋蓝调', cfg: { button_bg: 'rgba(0,15,30,0.65)', button_border: 'rgba(59,130,246,0.35)', button_text: '#dbeafe', hover_bg: 'rgba(59,130,246,0.3)', hover_border: '#3b82f6', number_color: '#93c5fd', paid_bg: 'rgba(74,222,128,0.15)', paid_text: '#4ade80', paid_border: 'rgba(74,222,128,0.3)', cost_bg: 'rgba(251,191,36,0.15)', cost_text: '#fbbf24', cost_border: 'rgba(251,191,36,0.3)', radius: '8px' } },
        { name: '玫瑰红', desc: '热烈浪漫，玫瑰色调', cfg: { button_bg: 'rgba(30,5,10,0.65)', button_border: 'rgba(244,63,94,0.35)', button_text: '#fecdd3', hover_bg: 'rgba(244,63,94,0.3)', hover_border: '#f43f5e', number_color: '#fda4af', paid_bg: 'rgba(74,222,128,0.15)', paid_text: '#4ade80', paid_border: 'rgba(74,222,128,0.3)', cost_bg: 'rgba(251,191,36,0.15)', cost_text: '#fbbf24', cost_border: 'rgba(251,191,36,0.3)', radius: '8px' } },
        { name: '暗夜青', desc: '清冷幽静，青色微光', cfg: { button_bg: 'rgba(0,20,25,0.65)', button_border: 'rgba(20,184,166,0.35)', button_text: '#ccfbf1', hover_bg: 'rgba(20,184,166,0.3)', hover_border: '#14b8a6', number_color: '#5eead4', paid_bg: 'rgba(74,222,128,0.15)', paid_text: '#4ade80', paid_border: 'rgba(74,222,128,0.3)', cost_bg: 'rgba(251,191,36,0.15)', cost_text: '#fbbf24', cost_border: 'rgba(251,191,36,0.3)', radius: '8px' } },
        { name: '极简白', desc: '浅色主题，简约明亮', cfg: { button_bg: 'rgba(255,255,255,0.92)', button_border: 'rgba(0,0,0,0.1)', button_text: '#1f2937', hover_bg: 'rgba(99,102,241,0.1)', hover_border: '#6366f1', number_color: '#6b7280', paid_bg: 'rgba(5,150,105,0.12)', paid_text: '#059669', paid_border: 'rgba(5,150,105,0.25)', cost_bg: 'rgba(217,119,6,0.12)', cost_text: '#d97706', cost_border: 'rgba(217,119,6,0.25)', radius: '8px' } }
      ];
      for (let i = 0; i < presetThemes.length; i++) {
        const th = presetThemes[i];
        await conn.query(
          'INSERT INTO choice_themes (name, description, style_config, is_preset, sort_order) VALUES (?, ?, ?, 1, ?)',
          [th.name, th.desc, JSON.stringify(th.cfg), i]
        );
      }
      console.log('[InitDB] 预设选项主题已插入 (' + presetThemes.length + '个)');
    }

    console.log('[InitDB] 数据库初始化完成!');
  } catch (err) {
    console.error('[InitDB] 数据库初始化失败:', err.message);
    console.error('[InitDB] 请检查数据库连接: ' + dbConfig.host + ':' + dbConfig.port);
  } finally {
    if (conn) await conn.end();
  }
}

module.exports = initDatabase;

/**
 * 角色系统列迁移（幂等：先查 INFORMATION_SCHEMA 再 ALTER）
 * 1. characters 补 game_id（有旧种子数据时先清掉——旧角色无游戏归属, 属废弃示例数据）
 * 2. dialogues / dialogue_library 补 character_id（对白关联角色→头像）
 * 3. dialogue_library 删 parent_id（对白库是平铺素材池, 无树结构）
 */
async function migrateCharacterColumns(conn, dbName) {
  // --- characters.game_id ---
  try {
    const [cols] = await conn.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='characters' AND COLUMN_NAME='game_id'",
      [dbName]);
    if (cols.length === 0) {
      // 先看有没有旧数据（旧示例角色无 game_id）
      const [cnt] = await conn.query('SELECT COUNT(*) c FROM characters');
      if (cnt[0].c > 0) {
        await conn.query('DELETE FROM characters');
        console.log('[InitDB] characters 含无归属旧数据, 已清空（旧示例角色）');
      }
      await conn.query('ALTER TABLE characters ADD COLUMN game_id INT NOT NULL COMMENT \'归属游戏\' AFTER id');
      // games 表存在才加外键
      const [gt] = await conn.query(
        "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME='games'", [dbName]);
      if (gt.length) {
        await conn.query('ALTER TABLE characters ADD FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE');
      }
      console.log('[InitDB] 已为 characters 表添加 game_id 字段(含外键)');
    }
  } catch (e) { console.warn('[InitDB] characters.game_id 迁移失败:', e.message); }

  // --- dialogues.character_id ---
  try {
    const [cols] = await conn.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='dialogues' AND COLUMN_NAME='character_id'",
      [dbName]);
    if (cols.length === 0) {
      await conn.query("ALTER TABLE dialogues ADD COLUMN character_id INT DEFAULT NULL COMMENT '关联角色(头像显示)' AFTER speaker");
      console.log('[InitDB] 已为 dialogues 表添加 character_id 字段');
    }
  } catch (e) { console.warn('[InitDB] dialogues.character_id 迁移失败:', e.message); }

  // --- dialogue_library.character_id ---
  try {
    const [cols] = await conn.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='dialogue_library' AND COLUMN_NAME='character_id'",
      [dbName]);
    if (cols.length === 0) {
      await conn.query("ALTER TABLE dialogue_library ADD COLUMN character_id INT DEFAULT NULL COMMENT '关联角色' AFTER speaker");
      console.log('[InitDB] 已为 dialogue_library 表添加 character_id 字段');
    }
  } catch (e) { console.warn('[InitDB] dialogue_library.character_id 迁移失败:', e.message); }

  // --- dialogues 门槛列（选项属性限制: 达到 min_value 才可选） ---
  try {
    const [cols] = await conn.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='dialogues' AND COLUMN_NAME='min_attr_id'",
      [dbName]);
    if (cols.length === 0) {
      await conn.query("ALTER TABLE dialogues ADD COLUMN min_attr_id INT DEFAULT NULL COMMENT '门槛属性(game_attributes.id, 达到min_value才能选)' AFTER character_id");
      await conn.query("ALTER TABLE dialogues ADD COLUMN min_value INT DEFAULT 0 COMMENT '门槛值(当前属性值>=min_value 才可选)' AFTER min_attr_id");
      console.log('[InitDB] 已为 dialogues 表添加 min_attr_id/min_value 门槛字段');
    }
  } catch (e) { console.warn('[InitDB] dialogues 门槛字段迁移失败:', e.message); }

  // --- 角色表情系统 ---
  try {
    const [c1] = await conn.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='characters' AND COLUMN_NAME='expressions'",
      [dbName]);
    if (c1.length === 0) {
      await conn.query("ALTER TABLE characters ADD COLUMN expressions TEXT DEFAULT NULL COMMENT '表情列表 JSON [{key,label,avatar}]' AFTER avatar");
      console.log('[InitDB] 已为 characters 表添加 expressions 字段');
    }
    const [c2] = await conn.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='dialogues' AND COLUMN_NAME='expression'",
      [dbName]);
    if (c2.length === 0) {
      await conn.query("ALTER TABLE dialogues ADD COLUMN expression VARCHAR(50) DEFAULT NULL COMMENT '表情key(对应characters.expressions.key, 空=默认头像)' AFTER character_id");
      console.log('[InitDB] 已为 dialogues 表添加 expression 字段');
    }
  } catch (e) { console.warn('[InitDB] 表情字段迁移失败:', e.message); }

  // --- 主角标记（每游戏唯一; 玩家开局命名替换主角对白说话人） ---
  try {
    const [c5] = await conn.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='characters' AND COLUMN_NAME='is_protagonist'",
      [dbName]);
    if (c5.length === 0) {
      await conn.query("ALTER TABLE characters ADD COLUMN is_protagonist TINYINT(1) DEFAULT 0 COMMENT '主角(每游戏唯一, 玩家命名替换其对白说话人)' AFTER is_hidden");
      console.log('[InitDB] 已为 characters 表添加 is_protagonist 字段');
    }
  } catch (e) { console.warn('[InitDB] characters.is_protagonist 迁移失败:', e.message); }

  // --- 对白文字特效 ---
  try {
    const [c3] = await conn.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='dialogues' AND COLUMN_NAME='text_effect'",
      [dbName]);
    if (c3.length === 0) {
      await conn.query("ALTER TABLE dialogues ADD COLUMN text_effect VARCHAR(20) DEFAULT NULL COMMENT '文字特效: angry/shock/sad/happy/whisper (空=普通)' AFTER expression");
      console.log('[InitDB] 已为 dialogues 表添加 text_effect 字段');
    }
    const [c4] = await conn.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='dialogues' AND COLUMN_NAME='text_size'",
      [dbName]);
    if (c4.length === 0) {
      await conn.query("ALTER TABLE dialogues ADD COLUMN text_size VARCHAR(20) DEFAULT NULL COMMENT '文字大小: small/medium/large/xlarge (空=默认)' AFTER text_effect");
      console.log('[InitDB] 已为 dialogues 表添加 text_size 字段');
    }
  } catch (e) { console.warn('[InitDB] text_effect/text_size 迁移失败:', e.message); }

  // --- dialogue_library 删 parent_id（平铺化） ---
  try {
    const [cols] = await conn.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='dialogue_library' AND COLUMN_NAME='parent_id'",
      [dbName]);
    if (cols.length > 0) {
      // 找到 parent_id 的外键名并删除
      const [fks] = await conn.query(
        "SELECT CONSTRAINT_NAME FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=? AND TABLE_NAME='dialogue_library' AND COLUMN_NAME='parent_id' AND REFERENCED_TABLE_NAME IS NOT NULL",
        [dbName]);
      for (const fk of fks) {
        await conn.query('ALTER TABLE dialogue_library DROP FOREIGN KEY `' + fk.CONSTRAINT_NAME + '`');
      }
      await conn.query('ALTER TABLE dialogue_library DROP COLUMN parent_id');
      console.log('[InitDB] dialogue_library 已移除 parent_id（平铺素材池化）');
    }
  } catch (e) { console.warn('[InitDB] dialogue_library.parent_id 迁移失败:', e.message); }
}

