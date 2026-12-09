export interface CodeSandboxInputFile {
  name: string;
  bytes: Uint8Array;
}

export interface CodeSandboxInspectImage {
  name: string;
  contentType: string;
  size: number;
  width?: number;
  height?: number;
  dataUrl: string;
}

export interface CodeSandboxOutputFile {
  name: string;
  contentType: string;
  size: number;
  bytes: Uint8Array;
}

export interface CodeSandboxExecutionResult {
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  mountedInputs: string[];
  stdout: string;
  stderr: string;
  inspectImages: CodeSandboxInspectImage[];
  outputFiles: CodeSandboxOutputFile[];
}

export interface CodeSandboxInfo {
  status: "ok";
  python: string;
  isolation: string;
  packages: string[];
  fonts: {
    serif: boolean;
    sans: boolean;
  };
}

export interface AgentCodeSandboxPort {
  readonly configured: boolean;
  info(signal?: AbortSignal): Promise<CodeSandboxInfo>;
  execute(
    input: {
      code: string;
      inputs?: CodeSandboxInputFile[];
      timeoutSec?: number;
    },
    signal?: AbortSignal,
  ): Promise<CodeSandboxExecutionResult>;
}
