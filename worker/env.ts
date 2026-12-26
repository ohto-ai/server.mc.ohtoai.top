export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;

  /** ohtoai SSO 管理端登录。 */
  SSO_ISSUER?: string;
  SSO_CLIENT_ID?: string;
  SSO_CLIENT_SECRET?: string;
  SSO_REDIRECT_URI?: string;
  SSO_INTERNAL_SECRET?: string;
  SSO_STATE_SECRET?: string;
  SESSION_SECRET?: string;
  SSO_ALLOW_PUBLIC_FALLBACK?: string;
  SSO_AUTH?: Fetcher;

  /** 检测配置。 */
  PING_MODE?: string;
  PING_TIMEOUT_MS?: string;
  MINECRAFT_PROTOCOL?: string;
  STATUS_STALE_SECONDS?: string;

  /** 仅本地开发：允许 wrangler dev 重写 Origin 后的同机请求。 */
  DEV_MODE?: string;
}

export interface AdminIdentity {
  email: string;
  name?: string;
  /** SSO account id (`sub`)，用于实时查询管理权限。 */
  userId: string;
}

export interface AppVariables {
  admin: AdminIdentity;
}

export type AppContext = {
  Bindings: Env;
  Variables: AppVariables;
};
