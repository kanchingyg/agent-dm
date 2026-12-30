import { describe, Notice } from "../api";
import { type Line, wrap } from "../lines";
import { openLink } from "../mac/system";
import type { Model } from "../model";
import { Form, Lines, Screen, useKeys, useModel, Zone } from "../ui/kit";

export { dictating, toggleDictation } from "../mac/voice";

const KEYS_PAGE = "https://console.groq.com/keys";
type Ask = { /** What was wrong with the last key. */ why?: string; /** A key is in use, so this replaces it. */ works?: boolean; /** What goes on once the key is saved. */ then?: { label: string; run: () => unknown } };

/** Asks for the speech key. */
export function askVoiceKey(model: Model, ask: Ask = {}): void {
  const screen = (
    <VoiceKey
      {...ask}
      onSaved={() => {
        if (model.screens.at(-1) !== screen) return;
        model.pop();
        model.say("Key saved. Ctrl+R dictates.");
        void ask.then?.run();
      }}
    />
  );
  model.push(screen);
}
/** The same box from the menu, saying whether there is a key already. */
export async function openVoiceKey(model: Model): Promise<void> {
  try {
    const { on, saved } = await model.api.voice();
    askVoiceKey(model, { works: on, why: saved && !on ? "The saved key no longer works. Paste a new one." : "" });
  } catch (error) {
    model.say(describe(error), true);
  }
}

/** What a pasted key looks like. The key itself stays hidden, so this says whether the paste went well. */
export function checkKey(text: string): { ok: boolean; text: string } | null {
  const key = text.trim();
  if (!key) return null;
  if (key.startsWith("xai-")) return { ok: false, text: "That is a Grok key, from xAI. This needs Groq, with a q." };
  if (/^gsk_[A-Za-z0-9]{20,}$/.test(key)) return { ok: true, text: "Groq key" };
  if (/^[A-Za-z0-9]{20,}$/.test(key)) return { ok: true, text: "Mistral key" };
  return { ok: false, text: "Not a full key yet. A Groq key starts with gsk_" };
}

function VoiceKey({ why, works, then, onSaved }: Ask & { onSaved: () => void }) {
  const model = useModel();
  const { theme } = model;
  const open = () => void (openLink(KEYS_PAGE) ? model.say("Opened in your browser.") : model.say(`Could not open it. Go to ${KEYS_PAGE}`, true));
  useKeys((input, key) => {
    if (key.ctrl && input === "o") open();
  });
  return (
    <Screen title={works ? "Change the dictation key" : "Set up dictation"} keys="Ctrl+O get a key · Enter save">
      {({ width }) => {
        const step = (n: number, text: string): Line => [{ t: `${n}  `, b: true, c: theme.accent }, { t: text, b: true }];
        const top: Line[] = [
          ...(why ? wrap([{ t: `✕ ${why}`, c: theme.err }], width) : works ? wrap([{ t: "✓ Dictation works. A new key replaces the saved one.", c: theme.ok }], width) : wrap([{ t: "Groq turns your speech into text. You do this once, for every device.", c: theme.muted }], width)),
          [],
          step(1, "Get your key from Groq"),
        ];
        return (
          <>
            <Lines lines={top} width={width} />
            <Zone onMouse={({ kind }) => kind === "down" && open()}>
              <Lines lines={[[{ t: "   " }, { t: " Open console.groq.com/keys ", b: true, c: theme.link, bg: theme.hover }]]} width={width} />
            </Zone>
            <Lines lines={[[], step(2, "Paste it here")]} width={width} />
            <Form
              width={width}
              enterSends
              submit={then?.label ?? "Save key"}
              fields={[{ id: "key", label: "Groq key", type: "secret", max: 200, placeholder: "gsk_…", hint: "Cmd+V to paste. It stays hidden. A Mistral key works too.", check: checkKey }]}
              onSubmit={async ({ key = "" }) => {
                const looks = checkKey(key);
                if (!looks?.ok) throw new Notice(looks ? "Check the key above and paste it again." : "Paste your key first.");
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
