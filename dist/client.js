/** An error whose message is safe to show to the model: it never contains the API token. */
export class VoizbotError extends Error {
    status;
    constructor(message, status) {
        super(message);
        this.status = status;
        this.name = "VoizbotError";
    }
}
const TIMEOUT_MS = 30_000;
export class VoizbotClient {
    config;
    fetchFn;
    constructor(config, fetchFn) {
        this.config = config;
        this.fetchFn = fetchFn ?? fetch;
    }
    buildUrl(path, query) {
        const url = new URL(`${this.config.baseUrl}${path}`);
        for (const [key, value] of Object.entries(query ?? {})) {
            if (value !== undefined)
                url.searchParams.set(key, String(value));
        }
        return url.toString();
    }
    async request(method, path, options = {}) {
        if (!this.config.apiToken) {
            throw new VoizbotError("VOIZBOT_API_TOKEN is not set. Create an API token in Voizbot Settings and pass it to this MCP server as an environment variable.");
        }
        const url = this.buildUrl(path, options.query);
        const headers = {
            Authorization: `Bearer ${this.config.apiToken}`,
            Accept: "application/json",
        };
        let body;
        if (options.body !== undefined) {
            headers["Content-Type"] = "application/json";
            body = JSON.stringify(options.body);
        }
        let response;
        try {
            response = await this.fetchFn(url, { method, headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
        }
        catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            throw new VoizbotError(this.redact(`Could not reach the Voizbot API at ${this.config.baseUrl}: ${reason}`));
        }
        const text = await response.text();
        const payload = parseJson(text);
        if (!response.ok) {
            throw new VoizbotError(this.redact(describeHttpError(response.status, payload, text)), response.status);
        }
        return payload ?? { ok: true };
    }
    redact(message) {
        const token = this.config.apiToken;
        return token ? message.split(token).join("[redacted]") : message;
    }
}
function parseJson(text) {
    if (!text)
        return undefined;
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}
function field(payload, key) {
    if (payload && typeof payload === "object" && key in payload) {
        return payload[key];
    }
    return undefined;
}
/** Turns an API error response into one line the model can act on. */
export function describeHttpError(status, payload, rawText = "") {
    const code = field(payload, "error");
    const message = field(payload, "message");
    const details = field(payload, "details");
    const parts = [];
    if (typeof code === "string")
        parts.push(code);
    if (typeof message === "string")
        parts.push(message);
    if (details !== undefined)
        parts.push(`details: ${JSON.stringify(details)}`);
    if (parts.length === 0 && rawText)
        parts.push(rawText.slice(0, 500));
    const detail = parts.length > 0 ? `: ${parts.join(" - ")}` : "";
    switch (status) {
        case 401:
            return "Voizbot rejected the API token (401). Check VOIZBOT_API_TOKEN or create a new token in Voizbot Settings.";
        case 403:
            return `Forbidden (403)${detail}`;
        case 404:
            return `Not found (404)${detail}. Check the id; list_phone_numbers, list_call_templates and list_calls return valid ids.`;
        case 400:
            return `Invalid request (400)${detail}`;
        case 422:
            return `Voizbot cannot place this call (422)${detail}`;
        case 429:
            return `Rate limited by Voizbot (429)${detail}. Wait before retrying.`;
        default:
            return status >= 500 ? `Voizbot API error (${status})${detail}` : `Request failed (${status})${detail}`;
    }
}
