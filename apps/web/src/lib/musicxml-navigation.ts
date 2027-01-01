import type { JumpDirective, RepeatDirective, VoltaEnding } from '@feelmyrythm/core';
import { children } from './musicxml-elements';

type Warn = (message: string) => void;
type Measure = { contents: Element };
type Marker = { name: string; measure: number };
type Command = {
  type: 'dc' | 'ds';
  measure: number;
  target?: string;
  fine: boolean;
  coda: boolean;
};
const maxRepeatPasses = 1000;
const descendants = (node: Element, name: string) =>
  Array.from(node.getElementsByTagNameNS('*', name));

function endingPasses(raw: string): number[] | undefined {
  const passes = new Set<number>();
  for (const token of raw.split(',')) {
    const range = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(token.trim().replace(/\.+$/, ''));
    if (!range) return;
    const first = Number(range[1]);
    const last = Number(range[2] ?? range[1]);
    if (first < 1 || last < first || last > maxRepeatPasses) return;
    for (let i = first; i <= last; i++) passes.add(i);
  }
  return [...passes];
}

function repeatsAndEndings(measures: Measure[], warn: Warn): RepeatDirective[] {
  const starts: number[] = [];
  const repeats: RepeatDirective[] = [];
  const endings: VoltaEnding[] = [];
  let pending: { start: number; passes: number[] } | undefined;
  for (const [index, { contents }] of measures.entries()) {
    const measure = index + 1;
    for (const bar of children(contents, 'barline')) {
      for (const ending of children(bar, 'ending')) {
        const type = ending.getAttribute('type');
        if (type === 'start') {
          const passes = endingPasses(ending.getAttribute('number') ?? '');
          if (!passes) {
            warn(measure + '마디의 반복 괄호 회차를 읽지 못했습니다.');
            continue;
          }
          if (pending) warn(pending.start + '마디에서 닫히지 않은 반복 괄호를 생략했습니다.');
          pending = { start: measure, passes };
        } else if (type === 'stop' || type === 'discontinue') {
          if (pending)
            endings.push({ measures: [pending.start, measure], forPass: pending.passes });
          else warn(measure + '마디 반복 괄호의 시작점을 찾지 못했습니다.');
          pending = undefined;
        } else warn(measure + '마디에서 지원하지 않는 반복 괄호를 생략했습니다.');
      }
      for (const repeat of children(bar, 'repeat')) {
        const direction = repeat.getAttribute('direction');
        if (direction === 'forward') {
          starts.push(measure);
          continue;
        }
        if (direction !== 'backward') {
          warn(measure + '마디의 반복 방향을 읽지 못했습니다.');
          continue;
        }
        const startMeasure = starts.pop() ?? 1;
        const times = Number(repeat.getAttribute('times') ?? 2);
        if (!Number.isInteger(times) || times < 2 || times > maxRepeatPasses) {
          warn(measure + '마디의 반복 횟수가 지원 범위(2~1000회)를 벗어나 생략했습니다.');
          continue;
        }
        if (repeat.hasAttribute('after-jump'))
          warn(
            measure +
              '마디의 after-jump 조건은 템포맵에서 구분할 수 없어 일반 반복으로 처리합니다.',
          );
        repeats.push({ type: 'repeat', startMeasure, endMeasure: measure, times });
      }
    }
  }
  if (pending) warn(pending.start + '마디의 열린 반복 괄호를 생략했습니다.');
  for (const start of starts) warn(start + '마디의 반복 시작에 대응하는 끝점을 찾지 못했습니다.');

  for (const ending of endings) {
    const [first, last] = ending.measures;
    // A second ending can begin immediately after the first ending's backward repeat.
    const repeat = repeats
      .filter((r) => r.startMeasure <= first && first <= r.endMeasure + (r.endings?.length ? 1 : 0))
      .sort((a, b) => b.startMeasure - a.startMeasure || a.endMeasure - b.endMeasure)[0];
    if (!repeat) {
      warn(first + '마디의 반복 괄호에 대응하는 반복을 찾지 못했습니다.');
      continue;
    }
    const passes = ending.forPass.filter((pass) => pass <= repeat.times);
    if (passes.length !== ending.forPass.length)
      warn(first + '마디 반복 괄호에서 반복 횟수 밖의 회차를 제외했습니다.');
    if (!passes.length) continue;
    if (repeat.endings?.some(({ measures: [a, b] }) => first <= b && a <= last)) {
      warn(first + '마디에서 겹치는 반복 괄호를 생략했습니다.');
      continue;
    }
    (repeat.endings ??= []).push({ measures: ending.measures, forPass: passes });
    repeat.endMeasure = Math.max(repeat.endMeasure, last);
  }
  const accepted: RepeatDirective[] = [];
  for (const r of repeats) {
    const conflict = accepted.some(
      (a) =>
        (r.startMeasure === a.startMeasure && r.endMeasure === a.endMeasure) ||
        (r.startMeasure < a.startMeasure &&
          a.startMeasure <= r.endMeasure &&
          r.endMeasure < a.endMeasure) ||
        (a.startMeasure < r.startMeasure &&
          r.startMeasure <= a.endMeasure &&
          a.endMeasure < r.endMeasure),
    );
    if (conflict)
      warn(
        r.startMeasure + '~' + r.endMeasure + '마디의 서로 교차하거나 중복한 반복을 생략했습니다.',
      );
    else accepted.push(r);
  }
  return accepted;
}

function markerName(name: string | null): string {
  return !name?.trim() || name.trim().toLowerCase() === 'yes' ? '' : name.trim();
}

function addMarker(markers: Marker[], name: string, measure: number) {
  if (!markers.some((m) => m.name === name && m.measure === measure))
    markers.push({ name, measure });
}

function resolveMarker(markers: Marker[], name?: string): number | undefined {
  const matches = new Set(markers.filter((m) => !name || m.name === name).map((m) => m.measure));
  return matches.size === 1 ? matches.values().next().value : undefined;
}

function readNavigation(measures: Measure[], warn: Warn): JumpDirective[] {
  const commands: Command[] = [];
  const segnos: Marker[] = [],
    codas: Marker[] = [],
    triggers: Marker[] = [];
  const fines = new Set<number>();
  for (const [index, { contents }] of measures.entries()) {
    const measure = index + 1;
    for (const context of children(contents)) {
      if (!['direction', 'sound', 'barline'].includes(context.localName)) continue;
      const words = descendants(context, 'words')
        .map((word) => word.textContent)
        .join(' ')
        .toLowerCase()
        .replace(/[^a-z]/g, '');
      const sounds = context.localName === 'direction' ? descendants(context, 'sound') : [context];
      let semanticCommand = false;
      let semanticMarker = false;
      let conditionalMarker = false;
      const insert = (type: 'dc' | 'ds', target?: string) => {
        const fine = words.includes('alfine'),
          coda = words.includes('alcoda');
        const name = type === 'ds' ? (target ?? '') : undefined;
        if (
          !commands.some(
            (item) =>
              item.type === type &&
              item.measure === measure &&
              item.target === name &&
              item.fine === fine &&
              item.coda === coda,
          )
        )
          commands.push({
            type,
            measure,
            ...(name === undefined ? {} : { target: name }),
            fine,
            coda,
          });
      };
      for (const sound of sounds) {
        const dc = sound.getAttribute('dacapo')?.toLowerCase() === 'yes';
        const ds = sound.hasAttribute('dalsegno');
        const marks = ['segno', 'tocoda', 'coda', 'fine'].some((m) => sound.hasAttribute(m));
        semanticMarker ||= marks;
        semanticCommand ||= dc || ds;
        if (sound.getAttribute('forward-repeat')?.toLowerCase() === 'yes')
          warn(measure + '마디의 forward-repeat 지시는 지원하지 않아 생략했습니다.');
        if ((dc || ds || marks) && sound.hasAttribute('time-only')) {
          warn(measure + '마디의 회차 조건이 붙은 이동 기호는 지원하지 않아 생략했습니다.');
          conditionalMarker ||= marks;
          continue;
        }
        if (sound.hasAttribute('segno'))
          addMarker(segnos, markerName(sound.getAttribute('segno')), measure);
        if (sound.hasAttribute('coda'))
          addMarker(codas, markerName(sound.getAttribute('coda')), measure);
        if (sound.hasAttribute('tocoda'))
          addMarker(triggers, markerName(sound.getAttribute('tocoda')), measure);
        if (sound.hasAttribute('fine')) fines.add(measure);
        if (dc && ds) {
          warn(measure + '마디의 동시 D.C.·D.S. 지시를 생략했습니다.');
          continue;
        }
        if (dc) insert('dc');
        if (ds) insert('ds', markerName(sound.getAttribute('dalsegno')));
      }
      if (!conditionalMarker)
        for (const [type, markers] of [
          ['segno', segnos],
          ['coda', codas],
        ] as const) {
          const labels = sounds.filter((s) => s.hasAttribute(type));
          for (const glyph of descendants(context, type)) {
            semanticMarker = true;
            addMarker(
              markers,
              markerName(
                glyph.getAttribute('id') ||
                  (labels.length === 1 ? labels[0]!.getAttribute(type) : null),
              ),
              measure,
            );
          }
        }
      if (!semanticCommand) {
        if (/^(dacapo|dc)(alfine|alcoda)?$/.test(words)) insert('dc');
        else if (/^(dalsegno|ds)(alfine|alcoda)?$/.test(words)) insert('ds');
        else if (!semanticMarker) {
          if (words === 'fine') fines.add(measure);
          else if (words === 'segno') addMarker(segnos, '', measure);
          else if (words === 'coda') addMarker(codas, '', measure);
          else if (words === 'tocoda' || words === 'alcoda') addMarker(triggers, '', measure);
          else if (/dacapo|dalsegno|tocoda|^(dc|ds)/.test(words))
            warn(measure + '마디의 이동 지시 문구를 해석할 수 없습니다.');
        }
      }
      if (
        (words || semanticCommand || semanticMarker) &&
        descendants(context, 'offset').some((e) => Number(e.textContent) !== 0)
      )
        warn(measure + '마디 안의 이동 지시는 마디 경계에서 적용합니다.');
    }
  }
  const kinds = new Map<number, Set<Command['type']>>();
  const choices = new Map<number, string[]>();
  for (const command of commands) {
    const group = kinds.get(command.measure) ?? new Set<Command['type']>();
    group.add(command.type);
    kinds.set(command.measure, group);
    const names = choices.get(command.measure) ?? [];
    names.push(
      (command.type === 'dc' ? 'D.C.' : 'D.S. ' + (command.target || 'Segno').slice(0, 64)) +
        (command.fine ? ' al Fine' : '') +
        (command.coda ? ' al Coda' : ''),
    );
    choices.set(command.measure, names);
  }
  const trigger = triggers.length === 1 ? triggers[0] : undefined;
  const destination = trigger ? resolveMarker(codas, trigger.name) : undefined;
  const coda =
    trigger && destination !== undefined && trigger.measure !== destination
      ? { type: 'coda' as const, toCodaMeasure: trigger.measure, codaMeasure: destination }
      : undefined;
  const jumps: JumpDirective[] = [];
  for (const command of commands) {
    if (kinds.get(command.measure)!.size !== 1) {
      warn(command.measure + '마디에 D.C.와 D.S.가 함께 지정되어 두 이동을 생략했습니다.');
      continue;
    }
    const alternatives = choices.get(command.measure)!;
    if (alternatives.length > 1) {
      warn(
        command.measure +
          '마디의 목적지 또는 종료 조건이 다릅니다. ' +
          alternatives.slice(0, 4).sort().join(' / ') +
          ' 중 하나를 편집기에서 선택하세요. 이동은 보류합니다.',
      );
      continue;
    }
    const infer = commands.length === 1 && !command.fine && !command.coda;
    const wantsFine = command.fine || (infer && fines.size > 0);
    const wantsCoda = command.coda || (infer && coda !== undefined);
    if (wantsFine && wantsCoda) {
      warn(command.measure + '마디의 Fine·Coda 목적지가 동시에 지정되어 이동을 생략했습니다.');
      continue;
    }
    const fine = fines.size === 1 ? [...fines][0] : undefined;
    if (wantsFine && fine === undefined) {
      warn(command.measure + '마디의 Fine 목적지가 없거나 여러 곳이어서 이동을 생략했습니다.');
      continue;
    }
    const segno = command.type === 'ds' ? resolveMarker(segnos, command.target) : undefined;
    if (command.type === 'ds' && segno === undefined) {
      warn(command.measure + '마디의 Segno 목적지가 없거나 여러 곳이어서 이동을 생략했습니다.');
      continue;
    }
    if (wantsCoda && !coda) {
      warn(command.measure + '마디의 To Coda·Coda 경로가 완전하지 않아 이동을 생략했습니다.');
      continue;
    }
    const flags = {
      atMeasure: command.measure,
      ...(wantsFine && fine !== undefined ? { alFine: fine } : {}),
      ...(wantsCoda ? { alCoda: true } : {}),
    };
    if (command.type === 'dc') jumps.push({ type: 'dc', ...flags });
    else if (segno !== undefined) jumps.push({ type: 'ds', ...flags, segnoMeasure: segno });
  }
  if (coda && jumps.some((j) => 'alCoda' in j && j.alCoda)) jumps.push(coda);
  else if (triggers.length || codas.length)
    warn('To Coda·Coda 표시에 연결되는 이동 경로를 찾지 못했습니다.');
  if (fines.size && !jumps.some((j) => 'alFine' in j))
    warn('Fine 표시에 연결되는 D.C.·D.S. 경로를 찾지 못했습니다.');
  if (segnos.length && !jumps.some((j) => j.type === 'ds'))
    warn('Segno 표시에 연결되는 D.S. 경로를 찾지 못했습니다.');
  return jumps;
}

export function musicXmlJumps(measures: Measure[], warn: Warn): JumpDirective[] {
  return [...repeatsAndEndings(measures, warn), ...readNavigation(measures, warn)];
}
