import { describe, expect, it } from "vitest";

import { buildOpenAiVideoFormData } from "./video-task-openai";

describe("deployed Grok multipart resolution contract", () => {
    it.each(["grok-imagine-video-1.5-preview", "grok-imagine-video-1.5"])("preserves explicit resolution for %s with automatic aspect ratio", async (model) => {
        for (const resolution of ["480p", "720p"]) {
            const form = await buildOpenAiVideoFormData({ model, prompt: "fixture", seconds: 10, resolution, imageUrls: [], origin: "http://localhost", cookie: "" });
            expect(form.get("resolution")).toBe(resolution);
            expect(form.has("size")).toBe(false);
        }
    });
    it.each([
        { model: "sora-2", protocol: "newapi" },
        { model: "MiniMax-H3", protocol: "openai" },
    ] as const)("omits Metaso fields for $protocol/$model", async ({ model, protocol }) => {
        const form = await buildOpenAiVideoFormData({ model, protocol, prompt: "fixture", seconds: 10, resolution: "2K", ratio: "1:1", imageUrls: [], origin: "http://localhost", cookie: "" });
        expect(form.has("resolution")).toBe(false);
        expect(form.has("ratio")).toBe(false);
    });
});
