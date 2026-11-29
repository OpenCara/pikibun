import type { HttpApiDefinition } from "./http-apis.js";

export interface HttpApiPreset {
  id: string;
  name: string;
  prefix: string;
  url: string;
  signIn: "token" | "header" | "basic" | "none";
  headerName?: string;
  hint: string;
  definition: HttpApiDefinition;
}

const input = (what: string) => ({
  type: "string",
  description: `${what}: a file_token from an earlier upload, a public https:// image URL, or the task_id of an earlier task whose output it takes`,
});

const taskInput = { type: "string", description: "The task_id of the earlier task whose model it works on (a generation, texture or rig task)" };

const generation = {
  model: { type: "string", description: "P2-20260801 (P2, the default: editable low-poly topology, 100-130 credits) or v3.1-20260211 (H3.1: 10-50 credits); also P1-20260311, v3.0-20250812, v2.5-20250123" },
  texture: { type: "boolean", description: "Texture the model (on unless false)" },
  pbr: { type: "boolean", description: "Physically based materials; forces texture. The API turns it on unless false is sent" },
  texture_quality: { type: "string", enum: ["fast", "standard", "detailed", "extreme"], description: "Texture tier: costs more from standard to extreme" },
  face_limit: { type: "integer", minimum: 48, description: "Most faces: P2 takes 48-50000 (25000 with quad), P1 50-20000" },
  quad: { type: "boolean", description: "Quad topology (output is FBX, not GLB)" },
  negative_prompt: { type: "string", maxLength: 255 },
} as const;

const asTask = "It starts a task and answers with its task_id: generation takes about 1 to 4 minutes, so read it with get_task until its status is success (or failed), then use its output URLs, which expire after a few minutes (get_task gives fresh ones). It spends the account's Tripo API credits.";

const tripo: HttpApiDefinition = {
  tools: [
    {
      name: "text_to_model", method: "POST", path: "/generation/text-to-model",
      description: `Generate a 3D model from a text prompt. ${asTask}`,
      inputSchema: { type: "object", properties: { prompt: { type: "string", maxLength: 1024, description: "What to model" }, ...generation }, required: ["prompt"], additionalProperties: true },
    },
    {
      name: "image_to_model", method: "POST", path: "/generation/image-to-model",
      description: `Generate a 3D model from one image. ${asTask}`,
      inputSchema: { type: "object", properties: { input: input("The image"), ...generation }, required: ["input"], additionalProperties: true },
    },
    {
      name: "multiview_to_model", method: "POST", path: "/generation/multiview-to-model",
      description: `Generate a 3D model from 2 to 4 views of one subject, front first, then left, back and right; or from [{"task_id": ...}] of an image_to_multiview task. ${asTask}`,
      inputSchema: {
        type: "object", required: ["inputs"], additionalProperties: true,
        properties: {
          inputs: { type: "array", minItems: 1, maxItems: 4, description: "Views as objects with one key each: [{\"front\": ...}, {\"left\": ...}, {\"back\": ...}, {\"right\": ...}], each a file_token, URL or task_id", items: { type: "object" } },
          ...generation,
        },
      },
    },
    {
      name: "text_to_image", method: "POST", path: "/generation/text-to-image",
      description: `Generate an image from a prompt, to model from afterwards (pass its task_id as image_to_model's input). ${asTask}`,
      inputSchema: {
        type: "object", required: ["prompt"], additionalProperties: true,
        properties: {
          prompt: { type: "string", maxLength: 1800 },
          model: { type: "string", description: "seedream_v4 (the default), seedream_v5, banana, banana_pro, banana2, chat_image_2, chat_image_2.5_flare or chat_image_2.5_sunburst" },
          template: { type: "string", enum: ["asset_extraction", "character_completion", "t_pose", "variants", "figure"] },
          negative_prompt: { type: "string" },
        },
      },
    },
    {
      name: "image_to_image", method: "POST", path: "/generation/image-to-image",
      description: `Edit or restyle an image (a T-pose, say) before modelling it. ${asTask}`,
      inputSchema: {
        type: "object", additionalProperties: true,
        properties: {
          input: input("The image"),
          inputs: { type: "array", items: { type: "string" }, description: "Several reference images instead of input, cited in the prompt as image[1], image[2]..." },
          prompt: { type: "string", maxLength: 1800 },
          model: { type: "string", description: "seedream_v5 (the default), banana, banana_pro, banana2, chat_image_2, chat_image_2.5_flare or chat_image_2.5_sunburst" },
          template: { type: "string", enum: ["t_pose", "character_completion", "3d_enhance", "variants", "figure"] },
        },
      },
    },
    {
      name: "texture_model", method: "POST", path: "/models/texture",
      description: `Texture, or texture again, an earlier task's model. ${asTask}`,
      inputSchema: {
        type: "object", required: ["input"], additionalProperties: true,
        properties: {
          input: taskInput,
          texture_prompt: { type: "object", description: "{\"text\": ...} or {\"image\": ...}, or {\"images\": [...]} of views, to guide the texture" },
          pbr: { type: "boolean" },
          texture_quality: generation.texture_quality,
          model: { type: "string", description: "v3.5-20260815 (the default), v3.0-20250812 or v2.5-20250123" },
        },
      },
    },
    {
      name: "convert_model", method: "POST", path: "/models/convert",
      description: `Convert an earlier task's model to another format. ${asTask}`,
      inputSchema: {
        type: "object", required: ["input", "format"], additionalProperties: true,
        properties: {
          input: taskInput,
          format: { type: "string", enum: ["GLTF", "USDZ", "FBX", "OBJ", "STL", "3MF"] },
          quad: { type: "boolean" },
          face_limit: { type: "integer", minimum: 1 },
          texture_format: { type: "string", enum: ["BMP", "DPX", "HDR", "JPEG", "OPEN_EXR", "PNG", "TARGA", "TIFF", "WEBP"] },
        },
      },
    },
    {
      name: "rig_check", method: "POST", path: "/animations/rig-check",
      description: `Check whether an earlier task's model can be rigged, and as which body type. ${asTask}`,
      inputSchema: { type: "object", required: ["input"], additionalProperties: true, properties: { input: taskInput } },
    },
    {
      name: "rig", method: "POST", path: "/animations/rig",
      description: `Rig an earlier task's model with a skeleton. ${asTask}`,
      inputSchema: {
        type: "object", required: ["input"], additionalProperties: true,
        properties: {
          input: taskInput,
          rig_type: { type: "string", enum: ["biped", "quadruped", "hexapod", "octopod", "avian", "serpentine", "aquatic", "others"] },
          model: { type: "string", description: "v3.0-20260909 (the default), v2.5-20260210 (for quadrupeds) or v1.0-20240301 (biped only)" },
          spec: { type: "string", enum: ["tripo", "mixamo", "actorcore", "unity", "unreal", "vrm"], description: "Bone naming, for bipeds" },
        },
      },
    },
    {
      name: "retarget", method: "POST", path: "/animations/retarget",
      description: `Animate a rigged model (the task_id of a rig task) with preset animations. ${asTask}`,
      inputSchema: {
        type: "object", required: ["input"], additionalProperties: true,
        properties: {
          input: taskInput,
          animation: { type: "string", description: "One preset, such as preset:biped:walk, preset:biped:run or preset:quadruped:walk" },
          animations: { type: "array", items: { type: "string" }, description: "Several presets instead of animation" },
        },
      },
    },
    {
      name: "get_task", method: "GET", path: "/tasks/{task_id}", readOnly: true,
      description: "Read a task: its status (queued, running, success, failed, banned...), progress, and once it succeeded, its output URLs (model, pbr_model, base_model, rendered_image), which expire after a few minutes. Costs nothing.",
      inputSchema: { type: "object", required: ["task_id"], properties: { task_id: { type: "string" } } },
    },
    {
      name: "list_tasks", method: "POST", path: "/tasks/list", readOnly: true,
      description: "Read up to 100 tasks at once by their ids. Costs nothing.",
      inputSchema: { type: "object", required: ["task_ids"], properties: { task_ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 100 } } },
    },
    {
      name: "get_balance", method: "GET", path: "/account/balance", readOnly: true,
      description: "The account's Tripo API credit balance, and the credits held for running tasks. Costs nothing.",
      inputSchema: { type: "object", properties: {} },
    },
  ],
};

export const httpApiPresets: readonly HttpApiPreset[] = Object.freeze([
  {
    id: "tripo", name: "Tripo", prefix: "tripo", url: "https://openapi.tripo3d.ai/v3", signIn: "token",
    hint: "Tripo's 3D generation API, with an API key (tsk_...) made at developers.tripo3d.ai. For a China mainland account, use https://openapi.tripo3d.com/v3 and a key from developers.tripo3d.com.",
    definition: tripo,
  },
]);

export function httpApiPreset(id: string): HttpApiPreset | undefined {
  return httpApiPresets.find(preset => preset.id === id);
}
