import { expect, test } from '@playwright/test';

declare global {
  interface Window {
    scheduledScoreDynamics: Array<{ midi: number; at: number; peak: number }>;
  }
}

function observeNoteEnvelopes() {
  const amplitudes = new WeakMap<AudioParam, number>();
  const envelopes = new WeakMap<OscillatorNode, GainNode>();
  window.scheduledScoreDynamics = [];
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Original Web Audio methods keep their receivers.
  const ramp = AudioParam.prototype.linearRampToValueAtTime;
  AudioParam.prototype.linearRampToValueAtTime = function (value, end) {
    amplitudes.set(this, Math.max(amplitudes.get(this) ?? 0, value));
    return ramp.call(this, value, end);
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Forward both native connect overloads.
  const connect = OscillatorNode.prototype.connect;
  Object.defineProperty(OscillatorNode.prototype, 'connect', {
    configurable: true,
    value(this: OscillatorNode, destination: AudioNode | AudioParam, ...indices: number[]) {
      if (destination instanceof GainNode) envelopes.set(this, destination);
      const connected: unknown = Reflect.apply(connect, this, [destination, ...indices]);
      return connected;
    },
  });
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Preserve the original node as receiver.
  const start = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function (when = 0) {
    const envelope = envelopes.get(this);
    const peak = envelope && amplitudes.get(envelope.gain);
    if (peak !== undefined)
      window.scheduledScoreDynamics.push({
        midi: Math.round(69 + 12 * Math.log2(this.frequency.value / 440)),
        at: when,
        peak,
      });
    start.call(this, when);
  };
}

function quarter(step: string, octave: number, voice: number, dynamics?: number) {
  const marking = dynamics === undefined ? '' : ` dynamics="${dynamics}"`;
  return `<note${marking}><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>2</duration><voice>${voice}</voice><type>quarter</type></note>`;
}

const score = `<?xml version="1.0"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
<direction><sound tempo="120"/></direction>
<direction><direction-type><dynamics><p/></dynamics></direction-type><offset sound="yes">2</offset><sound dynamics="50"/></direction>
${quarter('C', 4, 1)}${quarter('D', 4, 1, 100)}${quarter('E', 4, 1)}${quarter('F', 4, 1, 0)}
<backup><duration>8</duration></backup>
${quarter('G', 3, 2)}${quarter('A', 3, 2)}${quarter('B', 3, 2, 125)}${quarter('C', 4, 2)}
</measure><measure number="2"><note><pitch><step>G</step><octave>4</octave></pitch><duration>8</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>`;

test('applies offset dynamics in musical time, with silent and accented note overrides across voices', async ({
  page,
}) => {
  await page.addInitScript(observeNoteEnvelopes);
  await page.goto('/feelmyrythm/scores');
  await page.getByLabel('가져올 악보 파일').setInputFiles({
    name: 'Voices.musicxml',
    mimeType: 'application/vnd.recordare.musicxml+xml',
    buffer: Buffer.from(score),
  });
  await page.getByText('반주 파트 · 클릭만').click();
  await page.getByRole('checkbox', { name: 'Piano', exact: true }).check();
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  await expect
    .poll(() => page.evaluate(() => window.scheduledScoreDynamics.length), { timeout: 12000 })
    .toBe(8);
  const tones = await page.evaluate(() => window.scheduledScoreDynamics);
  const zero = Math.min(...tones.map((note) => note.at));
  const expected = [
    [55, 0, 90],
    [60, 0, 90],
    [57, 1, 45],
    [62, 1, 90],
    [59, 2, 113],
    [64, 2, 45],
    [60, 3, 45],
    [67, 4, 45],
  ] as const;
  for (const [midi, beat, velocity] of expected) {
    const tone = tones.find(
      (note) => note.midi === midi && Math.abs(note.at - zero - beat * 0.5) < 0.002,
    );
    expect(tone, `MIDI ${midi} on beat ${beat}`).toBeDefined();
    expect(tone!.peak).toBeCloseTo((0.08 * velocity) / 90, 6);
  }
  expect(tones.some((note) => note.midi === 65)).toBe(false);
});
