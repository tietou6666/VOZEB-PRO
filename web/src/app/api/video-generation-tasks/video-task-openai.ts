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

export async function buildOpenAiVideoFormData(input: OpenAiVideoFormInput) {
    if (input.imageUrls.length > 1) throw new Error("OpenAI 视频协议最多支持 1 张参考图");
    const formData = new FormData();
    formData.set("model", input.model);
    formData.set("prompt", input.prompt);
    formData.set("seconds", String(input.seconds));
    if (input.protocol === "newapi" && normalizeModelId(input.model) === "minimax-h3") {
        // Metaso's task plugin accepts only 768P and 2K as explicit resolutions.
        const resolution = input.resolution?.toUpperCase();
        if (resolution === "768P" || resolution === "2K") formData.set("resolution", resolution);
        if (input.ratio) formData.set("ratio", input.ratio === "7:3" ? "21:9" : input.ratio);
    } else if (input.resolution && /^(?:grok-imagine-video-1\.5-preview|grok-imagine-video-1\.5)$/.test(input.model)) {
        formData.set("resolution", input.resolution);
    }
    if (input.width && input.height) formData.set("size", `${input.width}x${input.height}`);
    if (input.imageUrls[0]) {
        const file = await imageReferenceToFile({ dataUrl: input.imageUrls[0], url: input.imageUrls[0] }, "input-reference.png", input.origin, input.cookie);
        formData.set("input_reference", file);
    }
    return formData;
}
