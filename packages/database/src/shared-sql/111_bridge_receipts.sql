-- When adding the shared gateway to an existing native installation, carry over
-- assertions spent before the shared RPC and its receipt table existed.
INSERT INTO senche.wx_bridge_receipt(jti,expires_at)
SELECT jti,expires_at FROM senche.sys_bridge_jti WHERE expires_at > clock_timestamp()
ON CONFLICT(jti) DO NOTHING;
