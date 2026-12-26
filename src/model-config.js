// Phase 1: configuration boundary only. No provider call and no candidate data transfer.
export function modelConfig(env = process.env) {
  const baseURL = env.AI_BASE_URL?.trim() || '';
  const model = env.AI_MODEL?.trim() || '';
  const apiKey = env.AI_API_KEY?.trim() || '';
  let validURL = false;
  try { validURL = ['https:', 'http:'].includes(new URL(baseURL).protocol); } catch {}
  return { baseURL, model, apiKey, configured: Boolean(validURL && model && apiKey) };
}
export function publicModelStatus(env) {
  const config = modelConfig(env);
  return { configured: config.configured, available: false, phase: 1, message: '模型调用将在后续阶段接入' };
}
