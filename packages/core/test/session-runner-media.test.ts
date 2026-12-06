import { describe, expect, test } from "bun:test"
import { DateTime, Effect } from "effect"
import { LLMEvent, Media } from "@opencode/ai/effect"
import { Bus } from "@opencode/core/bus"
import { Agent } from "@opencode/core/agent"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { Session } from "@opencode/core/session"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionMessage } from "@opencode/core/session/message"
import { createLLMEventPublisher } from "@opencode/core/session/runner/publish-llm-event"
import { toLLMMessages } from "@opencode/core/session/runner/to-llm-message"
import { Event } from "@opencode/schema/event"

const sessionID = Session.ID.make("ses_media_event_test")
const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"

function createCapture(providerMetadataKey = "google") {
  const published: Array<{ readonly type: string; readonly data: unknown }> = []
  const assistantMessageID = SessionMessage.ID.create()
  const bus: Pick<Bus.Interface, "publish"> = {
    publish: (definition, data) =>
      Effect.sync(() => {
        const event = { id: Event.ID.create(), type: definition.type, data } as Event.Payload<typeof definition>
        published.push({
          type: definition.durable ? Bus.versionedType(definition.type, definition.durable.version) : definition.type,
          data,
        })
        return event
      }),
  }

  const publisher = createLLMEventPublisher(bus, {
    sessionID,
    agent: Agent.ID.make("build"),
    model: {
      id: Model.ID.make("gemini-2.5-flash-image"),
      providerID: Provider.ID.make("google"),
    },
    providerMetadataKey,
    started: 0,
    assistantMessageID,
  })

  return { assistantMessageID, published, publisher }
}

describe("session runner assistant media", () => {
  test("publishes provider-executed image_generation tool events for LLMEvent.media", async () => {
    const { assistantMessageID, published, publisher } = createCapture("google")
    await Effect.runPromise(
      publisher.publish(
        LLMEvent.media({
          media: Media.base64(base64, "image/png"),
          providerMetadata: { google: { thoughtSignature: "sig_1" } },
        }),
      ),
    )

    const types = published.map((event) => event.type)
    expect(types).toContain(Bus.versionedType(SessionEvent.Step.Started.type, SessionEvent.Step.Started.durable!.version))
    expect(types).toContain(
      Bus.versionedType(SessionEvent.Tool.Input.Started.type, SessionEvent.Tool.Input.Started.durable!.version),
    )
    expect(types).toContain(Bus.versionedType(SessionEvent.Tool.Called.type, SessionEvent.Tool.Called.durable!.version))
    expect(types).toContain(
      Bus.versionedType(SessionEvent.Tool.Success.type, SessionEvent.Tool.Success.durable!.version),
    )

    const called = published.find(
      (event) =>
        event.type === Bus.versionedType(SessionEvent.Tool.Called.type, SessionEvent.Tool.Called.durable!.version),
    )?.data as { id: string; executed?: boolean; native?: Record<string, unknown> }
    expect(called.id).toBe(`media_${assistantMessageID}_0`)
    expect(called.executed).toBe(true)
    expect(called.native).toEqual({ thoughtSignature: "sig_1" })

    const success = published.find(
      (event) =>
        event.type === Bus.versionedType(SessionEvent.Tool.Success.type, SessionEvent.Tool.Success.durable!.version),
    )?.data as {
      id: string
      content: Array<{ type: string; uri?: string; mime?: string }>
      metadata?: Record<string, unknown>
      executed?: boolean
      native?: Record<string, unknown>
    }
    expect(success.id).toBe(`media_${assistantMessageID}_0`)
    expect(success.executed).toBe(true)
    expect(success.metadata).toEqual({ source: "assistant-media" })
    expect(success.native).toEqual({ thoughtSignature: "sig_1" })
    expect(success.content).toEqual([{ type: "file", uri: `data:image/png;base64,${base64}`, mime: "image/png" }])
  })

  test("replays stored assistant-media natively on the same provider and falls back to text across providers", () => {
    const stored: SessionMessage.Info = {
      id: SessionMessage.ID.make("msg_assistant_media"),
      type: "assistant",
      agent: Agent.ID.make("build"),
      model: {
        id: Model.ID.make("gemini-2.5-flash-image"),
        providerID: Provider.ID.make("google"),
      },
      time: { created: DateTime.makeUnsafe(1), completed: DateTime.makeUnsafe(2) },
      content: [
        {
          type: "tool",
          id: "media_msg_assistant_media_0",
          name: "image_generation",
          executed: true,
          native: { thoughtSignature: "sig_1" },
          state: {
            status: "completed",
            input: {},
            content: [{ type: "file", uri: `data:image/png;base64,${base64}`, mime: "image/png" }],
            metadata: { source: "assistant-media" },
          },
          time: { created: DateTime.makeUnsafe(1), ran: DateTime.makeUnsafe(1), completed: DateTime.makeUnsafe(2) },
        },
      ],
    }

    const googleReplay = toLLMMessages([stored], {
      id: Model.ID.make("gemini-2.5-flash-image"),
      providerID: Provider.ID.make("google"),
    })
    expect(googleReplay).toHaveLength(1)
    expect(googleReplay[0]?.content[0]).toMatchObject({
      type: "media",
      providerMetadata: { google: { thoughtSignature: "sig_1" } },
    })
    const mediaPart = googleReplay[0]?.content[0] as { type: "media"; media: Media.Asset }
    expect(mediaPart.media.inline()?.base64).toBe(base64)
    expect(mediaPart.media.mediaType).toBe("image/png")

    const crossProviderReplay = toLLMMessages([stored], {
      id: Model.ID.make("claude-sonnet"),
      providerID: Provider.ID.make("anthropic"),
    })
    expect(crossProviderReplay).toHaveLength(1)
    expect(crossProviderReplay[0]?.content).toEqual([{ type: "text", text: "[Generated image]" }])
  })
})
