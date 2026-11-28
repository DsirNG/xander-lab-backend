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
}
