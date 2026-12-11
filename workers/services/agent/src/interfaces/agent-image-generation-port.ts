import type { AgentImageModelEndpoint } from "./agent-image-model-gateway.js";

export interface AgentImageGenerationOptions {
  outputFormat: "png" | "gif";
  size?: string;
  frameCount?: number;
  frameDurationMs?: number;
}

export interface AgentGeneratedImage {
  bytes: Uint8Array;
  contentType: string;
  extension: string;
  model: string;
  size: string;
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number };
  animation?: { frameCount: number; durationMs: number; width: number; height: number };
}

export interface AgentImageGenerationPort {
  generate(endpoint: AgentImageModelEndpoint, prompt: string, options?: AgentImageGenerationOptions): Promise<AgentGeneratedImage>;
  /** Edits an existing image; the provider repaints the mask region and keeps the rest. */
  edit(endpoint: AgentImageModelEndpoint, input: AgentImageEditInput): Promise<AgentGeneratedImage>;
}

export interface AgentImageEditInput {
  image: { bytes: Uint8Array; contentType: string };
  /** Transparent pixels mark the region to repaint. Omit to let the model decide from the prompt. */
  mask?: { bytes: Uint8Array; contentType: string };
  prompt: string;
  size?: string;
}
