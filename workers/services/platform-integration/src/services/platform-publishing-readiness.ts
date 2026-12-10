import type { PlatformEnvironment } from "../interfaces/platform-environment.js";

/** 云端发布平台：它们的平台级业务密钥由运营方配置，用户授权另算。 */
export const CLOUD_PUBLISHING_PLATFORMS = ["csdn", "juejin", "wechat_mp"] as const;
export type CloudPublishingPlatform = (typeof CLOUD_PUBLISHING_PLATFORMS)[number];

export interface PublishingReadiness {
  enabled: boolean;
  ready: boolean;
  missingKeys: string[];
}

/** 掘金与公众号用用户自己的会话/AppID 发布，平台侧没有必需的签名密钥。 */
const REQUIRED_KEYS: Record<CloudPublishingPlatform, readonly string[]> = {
  csdn: [
    "PLATFORM_CSDN_API_KEY",
    "PLATFORM_CSDN_WEB_CONSOLE_SECRET",
    "PLATFORM_CSDN_ACCOUNT_API_KEY",
    "PLATFORM_CSDN_ACCOUNT_API_SECRET",
  ],
  juejin: [],
  wechat_mp: [],
};

const ENABLED_KEY: Record<CloudPublishingPlatform, string> = {
  csdn: "PLATFORM_CSDN_PUBLISHING_ENABLED",
  juejin: "PLATFORM_JUEJIN_PUBLISHING_ENABLED",
  wechat_mp: "PLATFORM_WECHAT_MP_PUBLISHING_ENABLED",
};

/** 计算各平台是否允许发布、平台级配置是否齐全。与用户账号授权状态无关。 */
export function publishingReadiness(
  env: PlatformEnvironment,
): Record<CloudPublishingPlatform, PublishingReadiness> {
  const values = env as unknown as Record<string, unknown>;
  return Object.fromEntries(CLOUD_PUBLISHING_PLATFORMS.map((platform) => {
    const enabled = values[ENABLED_KEY[platform]] !== "false";
    const missingKeys = REQUIRED_KEYS[platform].filter((key) => {
      const value = values[key];
      return typeof value !== "string" || value.trim().length === 0;
    });
    return [platform, { enabled, ready: enabled && missingKeys.length === 0, missingKeys }];
  })) as Record<CloudPublishingPlatform, PublishingReadiness>;
}
