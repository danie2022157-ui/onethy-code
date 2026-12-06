export * as GenerateImageTool from "./generate-image.js"

import { ToolFailure } from "@opencode/ai/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { ImageAspect, ImageResolution } from "@opencode/schema/generate"
import { Base64 } from "@opencode/schema/prompt"
import type { Tool } from "@opencode/schema/tool"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect, Schema } from "effect"
import path from "node:path"
import { FileAccess } from "../../file-access.js"
import { FileSystem } from "../../filesystem.js"
import { Generate } from "../../generate.js"
import { Location } from "../../location.js"
import { Model } from "../../model.js"
import { Permission } from "../../permission.js"
import { Provider } from "../../provider.js"
import { PositiveInt } from "../../schema.js"

export const name = "generate_image"

const MAX_COUNT = 4

const PREFERRED_MODELS = [
  "gpt-image-1.5",
  "gpt-image-1",
  "gpt-image-1-mini",
  "gemini-3-pro-image",
  "gemini-2.5-flash-image",
  "imagen-4",
  "grok-2-image",
]

const MIME_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
}

export const Input = Schema.Struct({
  prompt: Schema.String.annotate({
    description: "Detailed visual description of the image to generate or edit instructions.",
  }),
  model: Schema.optionalKey(Schema.String).annotate({
    description:
      "Optional image model ref ('provider/model' or model ID). When omitted, automatically selects the best connected image model.",
  }),
  aspect: Schema.optionalKey(ImageAspect).annotate({
    description: "Optional aspect ratio as width:height, such as '1:1', '16:9', '9:16', '4:3', or '3:4'.",
  }),
  resolution: Schema.optionalKey(ImageResolution).annotate({
    description: "Optional size tier such as '1K', '2K', or '4K'.",
  }),
  count: Schema.optionalKey(PositiveInt).annotate({
    description: "Number of images to generate (1..4, defaults to 1).",
  }),
  referenceImages: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: "Optional local image file paths to use as edit sources or style/subject references.",
  }),
  outputPath: Schema.optionalKey(Schema.String).annotate({
    description:
      "Optional workspace-relative or absolute file path where the generated image should also be saved (e.g. 'assets/hero.png').",
  }),
})

const GeneratedImageOutput = Schema.Struct({
  name: Schema.String,
  mime: Schema.String,
  savedPath: Schema.optionalKey(Schema.String),
})

const Output = Schema.Struct({
  model: Schema.String,
  count: Schema.Number,
  savedPaths: Schema.Array(Schema.String),
  images: Schema.Array(GeneratedImageOutput),
})

function extensionForMime(mime: string) {
  return MIME_EXTENSIONS[mime.toLowerCase()] ?? "png"
}

function buildSavePath(basePath: string, index: number, total: number, ext: string) {
  const parsed = path.parse(basePath)
  const suffix = total > 1 ? `-${index + 1}` : ""
  const fileExt = parsed.ext || `.${ext}`
  return path.join(parsed.dir, `${parsed.name}${suffix}${fileExt}`)
}

export const Plugin = {
  id: "opencode.tool.generate_image",
  effect: Effect.fn("GenerateImageTool.Plugin")(function* (ctx: Context) {
    const generate = yield* Generate.Service
    const models = yield* Model.Service
    const access = yield* FileAccess.Service
    const fs = yield* FileSystem.Service
    const location = yield* Location.Service
    const permission = yield* Permission.Service

    const pickImageModel = Effect.fn("GenerateImageTool.pickModel")(function* (requested?: string) {
      const available = yield* models.available(["image"])
      const trimmed = requested?.trim()

      if (trimmed) {
        const lower = trimmed.toLowerCase()
        const matched = available.find(
          (item) => `${item.providerID}/${item.id}`.toLowerCase() === lower || item.id.toLowerCase() === lower,
        )
        if (matched) return Model.Ref.make({ providerID: matched.providerID, id: matched.id })

        const slash = trimmed.indexOf("/")
        if (slash > 0 && slash < trimmed.length - 1) {
          return Model.Ref.make({
            providerID: Provider.ID.make(trimmed.slice(0, slash)),
            id: Model.ID.make(trimmed.slice(slash + 1)),
          })
        }

        const list = available.map((item) => `${item.providerID}/${item.id}`).join(", ")
        return yield* Effect.fail(
          new Error(
            available.length > 0
              ? `Image model '${requested}' not found. Available image models: ${list}`
              : `Image model '${requested}' not found and no image models are currently configured.`,
          ),
        )
      }

      if (available.length === 0) {
        return yield* Effect.fail(
          new Error(
            "No image generation model is available. Connect a provider with image models (such as OpenAI, Google/Gemini, xAI, Meta, or OpenRouter) in Settings -> Providers.",
          ),
        )
      }

      for (const id of PREFERRED_MODELS) {
        const match = available.find((item) => item.id.toLowerCase().includes(id))
        if (match) return Model.Ref.make({ providerID: match.providerID, id: match.id })
      }

      const first = available[0]!
      return Model.Ref.make({ providerID: first.providerID, id: first.id })
    })

    const readReferenceImages = Effect.fn("GenerateImageTool.readReferences")(function* (
      paths: readonly string[] | undefined,
      context: Tool.Context,
    ) {
      if (!paths || paths.length === 0) return []

      const targets = yield* Effect.forEach(paths, (item) => access.resolve({ path: item, kind: "file" }))
      yield* access.authorizeExternal(targets, context)

      return yield* Effect.forEach(targets, (target) =>
        Effect.gen(function* () {
          const bytes = yield* Effect.tryPromise(() => Bun.file(target.absolute).bytes())
          return {
            data: Base64.make(Buffer.from(bytes).toString("base64")),
            mime: FSUtil.mimeType(target.absolute),
            name: path.basename(target.absolute),
          }
        }),
      )
    })

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description:
            "Generate or edit images using a connected image generation model (e.g. OpenAI gpt-image, Google Gemini/Imagen, xAI Grok) and display them directly in the chat. Automatically selects a configured image model when `model` is omitted, and optionally saves the generated image file(s) to `outputPath`.",
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const ref = yield* pickImageModel(input.model)
              const modelLabel = `${ref.providerID}/${ref.id}`
              const refFiles = yield* readReferenceImages(input.referenceImages, context)
              const outputTarget = input.outputPath?.trim()
                ? yield* access.resolve({ path: input.outputPath.trim(), kind: "file" })
                : undefined

              if (outputTarget) yield* access.authorizeExternal([outputTarget], context)

              yield* permission.assert({
                action: name,
                resources: [modelLabel],
                save: ["*"],
                sessionID: context.sessionID,
                agent: context.agent,
                source: {
                  type: "tool",
                  messageID: context.messageID,
                  id: context.id,
                },
              })

              const count = input.count !== undefined ? Math.max(1, Math.min(MAX_COUNT, input.count)) : 1

              const result = yield* generate.image({
                model: ref,
                prompt: input.prompt,
                ...(refFiles.length > 0 ? { images: refFiles } : {}),
                ...(count !== 1 ? { n: count } : {}),
                ...(input.aspect ? { aspect: input.aspect } : {}),
                ...(input.resolution ? { resolution: input.resolution } : {}),
              })

              if (result.images.length === 0) {
                return yield* Effect.fail(new Error("Image model returned no images."))
              }

              const savedPaths: string[] = []
              const imageRecords: Array<typeof GeneratedImageOutput.Type> = []
              const fileParts: Array<{ type: "file"; uri: string; mime: string; name: string }> = []

              for (const [index, img] of result.images.entries()) {
                const ext = extensionForMime(img.mime)
                const filename = `generated-${index + 1}.${ext}`
                let savedPath: string | undefined

                if (outputTarget) {
                  const writeTarget = buildSavePath(outputTarget.absolute, index, result.images.length, ext)
                  const bytes = new Uint8Array(Buffer.from(img.data, "base64"))
                  const written = yield* fs.write({
                    path: path.isAbsolute(writeTarget) ? writeTarget : path.join(location.directory, writeTarget),
                    data: bytes,
                  })
                  savedPath = written.path
                  savedPaths.push(written.path)
                }

                const displayName = savedPath ? path.basename(savedPath) : filename
                imageRecords.push({
                  name: displayName,
                  mime: img.mime,
                  ...(savedPath ? { savedPath } : {}),
                })
                fileParts.push({
                  type: "file",
                  uri: `data:${img.mime};base64,${img.data}`,
                  mime: img.mime,
                  name: displayName,
                })
              }

              const summary =
                savedPaths.length > 0
                  ? `Generated ${result.images.length} image(s) with ${modelLabel} and saved to ${savedPaths.join(", ")}.`
                  : `Generated ${result.images.length} image(s) with ${modelLabel}.`

              return {
                output: {
                  model: modelLabel,
                  count: result.images.length,
                  savedPaths,
                  images: imageRecords,
                },
                content: [{ type: "text" as const, text: summary }, ...fileParts],
                metadata: {
                  model: modelLabel,
                  count: result.images.length,
                  ...(savedPaths.length > 0 ? { savedPaths } : {}),
                },
              }
            }).pipe(
              Effect.mapError((error) => {
                const message = error instanceof Error ? error.message : String(error)
                return new ToolFailure({ message: `Image generation failed: ${message}`, error })
              }),
            ),
        }),
      )
      .pipe(Effect.orDie)
  }),
}
