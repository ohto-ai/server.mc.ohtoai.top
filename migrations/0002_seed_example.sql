-- 首次部署时放入一台示例服务器，方便直接看到效果；可在管理后台修改或删除。
-- 只有在本应用的 mc_status_servers 表为空时才会插入，不会影响共用同一 D1 的其他应用。
INSERT INTO mc_status_servers (name, host, port, note, visible, sort_order, created_at, updated_at)
SELECT
  'Xcon 服务器',
  'xcon.top',
  NULL,
  '示例服务器，可在管理后台修改或删除',
  1,
  0,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM mc_status_servers);
