export const DEFAULT_BASE_URL = "https://api.voizbot.com/v1";
/** Accepts the base URL with or without the trailing /v1, like the Python CLI. */
export function normalizeBaseUrl(value) {
    const raw = (value ?? "").trim().replace(/\/+$/, "");
    if (!raw)
        return DEFAULT_BASE_URL;
    return raw.endsWith("/v1") ? raw : `${raw}/v1`;
}
export function loadConfig(env = process.env) {
    const phoneNumberId = env.VOIZBOT_PHONE_NUMBER_ID?.trim();
    return {
        apiToken: env.VOIZBOT_API_TOKEN?.trim() ?? "",
        // VOIZBOT_API_BASE_URL is the name the Python CLI uses.
        baseUrl: normalizeBaseUrl(env.VOIZBOT_BASE_URL ?? env.VOIZBOT_API_BASE_URL),
        defaultPhoneNumberId: phoneNumberId ? phoneNumberId : undefined,
    };
}
