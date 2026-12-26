-- 记录直连探测时 SRV 解析到的实际连接目标，供公开 API / 状态图展示。
ALTER TABLE mc_status_snapshots ADD COLUMN srv_host TEXT;
ALTER TABLE mc_status_snapshots ADD COLUMN srv_port INTEGER;
