import { readFile, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";

import { CREATIVE_UPLOAD_MAX_BYTES } from "@/lib/creative-upload";
import type { AiTextMessage } from "@/types/ai";
import { getServerDataDir } from "./data-dir";
import { GenerationSubmissionSafeFailure } from "./generation-submission-error";
import { localMediaStorageKeyFromValue } from "./local-media-references";
import { getLocalMediaRegistration, isLocalMediaRegistrationExpired, type LocalMediaRegistration } from "./local-media-registry";
import { limitMediaResponseBody } from "./media-response-limit";
import { TEXT_MODEL_REQUEST_TIMEOUT_MS } from "./model-request-policy";
import { createExternalMediaReadUrl } from "./object-storage-service";
import { createSignedGenerationAssetUrl, createSignedReferenceAssetUrl } from "./reference-asset-access";
import { fetchSafeOutbound } from "./safe-outbound-fetch";

export const AGENT_PLAN_REQUEST_SCOPE = "agent-plan";

export async function agentTextContent(prompt: string, urls: string[], userId: string): Promise<AiTextMessage["content"]> {
    const images = await Promise.all(Array.from(new Set(urls)).map((url) => agentImageInput(url, userId)));
    return textWithImages(prompt, images);
}

export function textWithImages(prompt: string, urls: string[]): AiTextMessage["content"] {
    return urls.length ? [{ type: "text", text: prompt }, ...urls.map((url) => ({ type: "image_url" as const, image_url: { url } }))] : prompt;
}

type PlannerImagePart = { type?: unknown; image_url?: string | { url?: unknown } };

export async function signAgentPlanImageUrls(payload: Record<string, unknown>, userId: string, internalOrigin: string, publicOrigin: string) {
    const parts: PlannerImagePart[] = [payload.messages, payload.input].flatMap((messages) => (Array.isArray(messages) ? messages.flatMap((message) => (Array.isArray(message?.content) ? message.content : [])) : []));
    const changed = await Promise.all(
        parts.map(async (part) => {
            const chatImage = part?.type === "image_url" && typeof part.image_url === "object" ? part.image_url : undefined;
            const url = part?.type === "input_image" ? part.image_url : chatImage?.url;
            if (typeof url !== "string") return false;
            const signed = await signAgentImageInput(url, userId, internalOrigin, publicOrigin);
            if (signed === url) return false;
            if (chatImage) chatImage.url = signed;
            else part.image_url = signed;
            return true;
        }),
    );
    return changed.some(Boolean) ? JSON.stringify(payload) : undefined;
}

export function resolveTextMessageImages(messages: AiTextMessage[], userId: string): Promise<AiTextMessage[]> {
    return Promise.all(
        messages.map(async (message) => ({
            ...message,
            content: Array.isArray(message.content)
                ? await Promise.all(message.content.map(async (part) => (part.type === "image_url" && localMediaStorageKeyFromValue(part.image_url.url) ? { ...part, image_url: { url: await agentImageInput(part.image_url.url, userId) } } : part)))
                : message.content,
        })),
    );
}

async function signAgentImageInput(value: string, userId: string, internalOrigin: string, publicOrigin: string) {
    const url = URL.parse(value, internalOrigin);
    const pathname = url && (url.origin === publicOrigin || url.origin === internalOrigin) ? url.pathname : "";
    const scope = pathname.startsWith("/api/reference-assets/") ? "reference" : pathname.startsWith("/api/generation-log-assets/") ? "generation" : undefined;
    const storageKey = localMediaStorageKeyFromValue(scope ? pathname : /^(temporary|permanent)\//.test(value) ? value : "");
    if (!storageKey) {
        if (scope) throw new GenerationSubmissionSafeFailure("参考图片地址无效，无法读取实际画面", 400);
        return externalAgentImageInput(value);
    }
    const registration = await requireAgentImageRegistration(storageKey, userId, scope);
    const sign = registration.scope === "reference" ? createSignedReferenceAssetUrl : createSignedGenerationAssetUrl;
    const signedUrl = sign(registration.storageKey, publicOrigin, registration.ownerUserId);
    if (!signedUrl) throw new GenerationSubmissionSafeFailure("参考图片签名不可用，请联系管理员检查站点签名配置", 500);
    return signedUrl;
}

async function requireAgentImageRegistration(storageKey: string, userId: string, scope?: LocalMediaRegistration["scope"]) {
    const registration = await getLocalMediaRegistration(storageKey);
    if (!registration || registration.ownerUserId !== userId || (scope && registration.scope !== scope) || registration.type !== "image" || isLocalMediaRegistrationExpired(registration)) {
        throw new GenerationSubmissionSafeFailure("参考图片不存在、已过期或无权读取", 400);
    }
    if (registration.bytes > CREATIVE_UPLOAD_MAX_BYTES) throw new GenerationSubmissionSafeFailure("参考图片超过上传大小限制", 413);
    if (!registration.mimeType.startsWith("image/")) throw new GenerationSubmissionSafeFailure("参考图片内容无效", 400);
    return registration;
}

function externalAgentImageInput(value: string) {
    if (/^https?:\/\//i.test(value)) return value;
    const data = value.match(/^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)$/i);
    if (!data || !Buffer.from(data[2], "base64").length) throw new GenerationSubmissionSafeFailure("参考图片地址无效，无法读取实际画面", 400);
    if (Buffer.byteLength(data[2], "base64") > CREATIVE_UPLOAD_MAX_BYTES) throw new GenerationSubmissionSafeFailure("参考图片超过上传大小限制", 413);
    return value;
}

async function agentImageInput(value: string, userId: string) {
    const storageKey = localMediaStorageKeyFromValue(value);
    if (!storageKey) return externalAgentImageInput(value);
    const registration = await requireAgentImageRegistration(storageKey, userId);
    let bytes: Buffer;
    if (registration.storageProvider === "object") {
        const url = await createExternalMediaReadUrl(new Request("http://localhost/"), registration);
        if (!url) throw new Error("参考图片读取失败");
        const response = await fetchSafeOutbound(url, { signal: AbortSignal.timeout(TEXT_MODEL_REQUEST_TIMEOUT_MS) });
        if (!response.ok) throw new Error("参考图片读取失败");
        bytes = Buffer.from(await new Response(limitMediaResponseBody(response.body, CREATIVE_UPLOAD_MAX_BYTES, TEXT_MODEL_REQUEST_TIMEOUT_MS)).arrayBuffer());
    } else {
        const mediaRoot = resolve(getServerDataDir(), registration.scope === "reference" ? "reference-assets" : "generation-assets");
        const filePath = resolve(mediaRoot, storageKey);
        if (!filePath.startsWith(mediaRoot + sep)) throw new Error("参考图片地址无效");
        if ((await stat(filePath)).size > CREATIVE_UPLOAD_MAX_BYTES) throw new Error("参考图片超过上传大小限制");
        bytes = await readFile(filePath);
    }
    if (!bytes.length || bytes.length > CREATIVE_UPLOAD_MAX_BYTES) throw new Error("参考图片内容无效");
    return "data:" + registration.mimeType + ";base64," + bytes.toString("base64");
}
