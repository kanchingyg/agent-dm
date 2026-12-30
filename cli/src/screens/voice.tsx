import { Notice } from "../api";
import { type Line, wrap } from "../lines";
import type { Model } from "../model";
import { Form, Lines, Screen, useModel } from "../ui/kit";

export { dictating, toggleDictation } from "../mac/voice";

/** Asks for the speech key. `why` says what was wrong with the last one. */
export function askVoiceKey(model: Model, why = ""): void {
  const screen = (
    <VoiceKey
      why={why}
      onSaved={() => {
        if (model.screens.at(-1) === screen) model.pop();
        model.say("Key saved. Start dictation again to talk.");
      }}
    />
  );
  model.push(screen);
}

function VoiceKey({ why, onSaved }: { why: string; onSaved: () => void }) {
  const model = useModel();
  const { theme } = model;
  return (
    <Screen title="Voice needs a key" keys="Ctrl+S save">
      {({ width }) => {
        const lines: Line[] = [
          ...(why ? [...wrap([{ t: why, c: theme.err }], width), []] : []),
          ...wrap([{ t: "Paste a key from Mistral (Voxtral) or Groq (Whisper; with a q, not Grok). It turns your speech into text." }], width),
          ...wrap([{ t: "console.mistral.ai/api-keys", c: theme.link }], width),
          ...wrap([{ t: "console.groq.com/keys", c: theme.link }], width),
          [],
        ];
        return (
          <>
            <Lines lines={lines} width={width} />
            <Form
              width={width}
              submit="Save"
              fields={[{ id: "key", label: "Mistral or Groq key", type: "secret", max: 200 }]}
              onSubmit={async ({ key = "" }) => {
                if (!/^(gsk_)?[A-Za-z0-9]{20,}$/.test(key.trim())) throw new Notice("Paste a Mistral key, or a Groq key starting gsk_.");
                await model.api.setVoiceKey(key.trim());
                onSaved();
              }}
            />
          </>
        );
      }}
    </Screen>
  );
}
