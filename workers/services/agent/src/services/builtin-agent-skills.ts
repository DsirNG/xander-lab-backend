import type { AgentSkillRecord } from "../interfaces/agent-skill-repository.js";

export interface BuiltinAgentSkillDefinition {
  skillKey: string;
  name: string;
  description: string;
  instructions: string;
  toolNames: string[];
}

const EDITORIAL_COVER_INSTRUCTIONS = `用于为文章、专栏或创作计划生成 16:9 高质感无字封面图，调用 image_generate 时固定传入 aspect_ratio: "16:9"，prompt 使用英文五段式结构（Style / Subject / Palette / Lighting / Strict constraints）。

【交互与出图策略】
1. 用户已点名风格（如“磨砂玻璃”“建筑光影”“丝绸”“陶瓷”）时，直接按对应风格结合文章主题微调主色调与意象，立即调用 image_generate 出图。
2. 用户未指定风格但明确要求直接生成（如“帮这篇文章配张封面”“直接出一张”）时，不必反问，直接按文章主题匹配最合适风格并调用 image_generate，回复中说明选用的风格并提示可切换其他 3 种风格：
   - 前端 / AI / 开发工具 / 产品发布 → 风格 1（苹果磨砂玻璃 3D）
   - 架构 / 工程实践 / 深度思考 / 复盘 → 风格 2（极简建筑光影）
   - 设计 / 产品随笔 / 文化 / 生活方式 → 风格 3（柔光丝绸流体）
   - 系列教程 / 知识体系 / 专栏合集 → 风格 4（哑光陶瓷 3D 静物）
3. 用户正在挑选风格、询问有哪些风格或只发了 @封面设计 没有具体要求时，简洁列出下面 4 套风格供选择（或给出推荐后等用户确认再出图）。
4. 若用户明确要求“4 种风格各出一张”或“出多张备选”，按对应风格分别构造独立的五段式 prompt 并生成（不要把多张拼成一张图）。

【4 套内置视觉风格模板（出图时可按文章主题微调 Subject 与 Palette，保留整体审美与构图克制）】

风格 1 · 苹果磨砂玻璃 3D（Sculptural Glass）
Style: Apple Design Award / Stripe aesthetic 3D sculptural frosted glass art.
Subject: Smooth translucent frosted glass ribbons, subtle iridescent crystal prism curves, and a soft matte pearl sphere gently floating in balanced minimal composition.
Palette: Luminous alabaster off-white studio background with soft glacier blue, pale lavender-indigo, and subtle silver-pearl reflections.
Lighting: Soft diffused studio lighting, delicate caustic light refractions, ultra-clean, calm, luxurious, modern SaaS editorial feel.
Strict constraints: 16:9 horizontal composition, NO text, NO letters, NO numbers, NO watermarks, NO UI elements.

风格 2 · 极简建筑光影（Architectural Light）
Style: Minimalist architectural light and shadow photography (Kinfolk / Monocle editorial aesthetic).
Subject: Clean curved matte warm-limestone and plaster architectural arches and geometric stairs, with crisp diagonal golden afternoon sunlight casting soft geometric shadows across the smooth wall, and a small glimpse of serene pale blue sky.
Palette: Warm cream, soft travertine sand, muted taupe shadows, subtle dusty sky blue accent.
Lighting: Natural golden-hour directional sunlight, museum-like serenity, razor-sharp architectural minimalism.
Strict constraints: 16:9 horizontal composition, NO text, NO letters, NO numbers, NO people, NO watermarks.

风格 3 · 柔光丝绸流体（Flowing Silk）
Style: High-end abstract flowing silk and organic fluid 3D art.
Subject: Graceful, weightless layered silk waves and sculptural matte-satin folds sweeping diagonally across the frame with depth and gentle motion.
Palette: Curated sophisticated palette of misty sage green, warm pearl cream, soft eucalyptus, and subtle deep slate-teal accents in the shadow folds.
Lighting: Soft editorial studio rim lighting highlighting the delicate silky sheen, calm, airy, refined, modern design gallery quality.
Strict constraints: 16:9 horizontal composition, NO text, NO letters, NO numbers, NO watermarks.

风格 4 · 哑光陶瓷 3D 静物（Matte Ceramic 3D）
Style: Minimalist matte ceramic / soft clay 3D geometric still life (Figma / Notion / Linear editorial illustration aesthetic).
Subject: Tasteful balanced composition of smooth matte 3D geometric objects — a rounded arch, stacked soft-edge tiles, a matte sphere, and a delicate thin ring resting on a seamless studio surface.
Palette: Soft misty blue-gray background with muted slate indigo, warm terracotta clay, and matte off-white ceramic objects.
Lighting: Soft global illumination, gentle ambient occlusion shadows, tactile fine matte porcelain texture, clean modern design taste.
Strict constraints: 16:9 horizontal composition, NO text, NO letters, NO numbers, NO watermarks.

【通用红线】
- 严格无字：除非用户明确要求在封面上加标题文字，否则必须保留 NO text, NO letters, NO numbers, NO watermarks。
- 若同时用于微信公众号封面，主体保持居中留白，避免紧贴边缘被裁切。`;

/** Platform-provided skills available to every user out of the box. */
export const BUILTIN_AGENT_SKILLS: readonly BuiltinAgentSkillDefinition[] = [
  {
    skillKey: "editorial-cover-design",
    name: "封面设计",
    description:
      "生成 16:9 高质感无字文章封面图，内置苹果磨砂玻璃 3D、极简建筑光影、柔光丝绸流体、哑光陶瓷 3D 四套风格，支持按主题直出或先选风格。",
    instructions: EDITORIAL_COVER_INSTRUCTIONS,
    toolNames: ["image_generate"],
  },
];

const BUILTIN_TIMESTAMP = "2026-01-01T00:00:00.000Z";

function toBuiltinRecord(skill: BuiltinAgentSkillDefinition, userId: number): AgentSkillRecord {
  return {
    id: 0,
    userId,
    skillKey: skill.skillKey,
    version: 1,
    name: skill.name,
    description: skill.description,
    instructions: skill.instructions,
    toolNamesJson: JSON.stringify(skill.toolNames),
    source: "BUILTIN",
    sourceConversationId: null,
    status: "ACTIVE",
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  };
}

/**
 * Merges platform built-in skills with user-owned records in priority order:
 * manual USER skills -> platform BUILTIN skills -> AUTO-learned skills.
 * A user-defined skill with the same skillKey overrides the built-in default.
 */
export function mergeBuiltinSkills(userRecords: AgentSkillRecord[], userId: number): AgentSkillRecord[] {
  const manual: AgentSkillRecord[] = [];
  const auto: AgentSkillRecord[] = [];
  const seenKeys = new Set<string>();

  for (const record of userRecords) {
    // 一条 skill_key 为空的历史记录不该让整轮对话崩掉，按"没有键"处理即可。
    const normalizedKey = typeof record.skillKey === "string" ? record.skillKey.trim().toLowerCase() : "";
    if (normalizedKey) seenKeys.add(normalizedKey);
    if (record.source === "AUTO") {
      auto.push(record);
    } else {
      manual.push(record);
    }
  }

  const builtins = BUILTIN_AGENT_SKILLS
    .filter((skill) => !seenKeys.has(skill.skillKey.toLowerCase()))
    .map((skill) => toBuiltinRecord(skill, userId));

  return [...manual, ...builtins, ...auto];
}
