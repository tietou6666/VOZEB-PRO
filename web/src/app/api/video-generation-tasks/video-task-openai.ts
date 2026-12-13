import { imageReferenceToFile } from "@/app/api/image-tasks/image-task-support";
import type { SystemChannelProtocol } from "@/lib/auth/store-types";
import { normalizeModelId } from "@/lib/model-capability";

type OpenAiVideoFormInput = {
    model: string;
    protocol?: SystemChannelProtocol;
    prompt: string;
    seconds: number;
    resolution?: string;
    ratio?: string;
    width?: number;
    height?: number;
    imageUrls: string[];
    origin: string;
    cookie: string;
};

export function isNewApiMiniMaxH3(model: string, protocol?: SystemChannelProtocol) {
    return protocol === "newapi" && normalizeModelId(model) === "minimax-h3";
}

export async function buildOpenAiVideoFormData(input: OpenAiVideoFormInput) {
    const miniMaxH3 = isNewApiMiniMaxH3(input.model, input.protocol);
    if (!miniMaxH3 && input.imageUrls.length > 1) throw new Error("OpenAI 视频协议最多支持 1 张参考图");
    const formData = new FormData();
    formData.set("model", input.model);
    formData.set("prompt", input.prompt);
    formData.set("seconds", String(input.seconds));
    if (miniMaxH3) {
        // Metaso's task plugin accepts only 768P and 2K as explicit resolutions.
        const resolution = input.resolution?.toUpperCase();
        if (resolution === "768P" || resolution === "2K") formData.set("resolution", resolution);
        if (input.ratio) formData.set("ratio", input.ratio === "7:3" ? "21:9" : input.ratio);
    } else if (input.resolution && /^(?:grok-imagine-video-1\.5-preview|grok-imagine-video-1\.5)$/.test(input.model)) {
        formData.set("resolution", input.resolution);
    }
    if (input.width && input.height) formData.set("size", `${input.width}x${input.height}`);
    const files = await Promise.all(input.imageUrls.map((url) => imageReferenceToFile({ dataUrl: url, url }, "input-reference.png", input.origin, input.cookie)));
    for (const file of files) formData.append("input_reference", file);
    return formData;
}
