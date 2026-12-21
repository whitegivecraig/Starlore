/**
 * 接口报错 → 是否适合提供「检查接口连接」一键直达（去接口页并自动跑一次真对话探测）。
 * 纯文案判定，供热层级 error 卡片使用。
 */

const CONNECTION_ERROR_PATTERN = /连不上|无法连接|鉴权失败|等首字太久|找不到接口|还没选模型|未配置模型|\(\s*40[134]\s*\)|401|403|404/;

export function shouldOfferConnectionCheck(title: string | null | undefined): boolean {
  if (!title) return false;
  return CONNECTION_ERROR_PATTERN.test(title);
}