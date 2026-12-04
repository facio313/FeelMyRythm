import { expandTimeline } from '@feelmyrythm/core';
import { describe, expect, it } from 'vitest';
import volta from '../../../server/tests/fixtures/musicxml/volta.musicxml?raw';
import daCapo from '../../../server/tests/fixtures/musicxml/dc-al-fine.musicxml?raw';
import dalSegno from '../../../server/tests/fixtures/musicxml/ds-al-coda.musicxml?raw';
import barlineRoute from '../../../server/tests/fixtures/musicxml/barline-navigation.musicxml?raw';
import ambiguous from '../../../server/tests/fixtures/musicxml/ambiguous-navigation.musicxml?raw';
import { parseMusicXmlAccompaniment } from './musicxml-accompaniment';
import { buildAccompanimentTones } from './scoreAccompaniment';
import { musicXmlToTempoMap } from './musicxml-tempo';

function score(measures: string[]): string {
  return (
    '<score-partwise><part id="p">' +
    measures.map((measure) => '<measure>' + measure + '</measure>').join('') +
    '</part></score-partwise>'
  );
}

const repeatStart = '<barline location="left"><repeat direction="forward"/></barline>';
const repeatEnd = '<barline location="right"><repeat direction="backward"/></barline>';

describe('MusicXML playback order', () => {
  it.each([
    ['standalone sound and barline markers', barlineRoute, [1, 2, 3, 1, 2, 4]],
    ['volta', volta, [1, 2, 3, 1, 2, 4]],
    ['D.C. al Fine', daCapo, [1, 2, 3, 4, 5, 6, 1, 2, 3]],
    ['D.S. al Coda', dalSegno, [1, 2, 3, 4, 5, 6, 2, 3, 4, 7]],
    [
      'nested repeats',
      score([repeatStart, repeatStart, repeatEnd, repeatEnd]),
      [1, 2, 3, 2, 3, 4, 1, 2, 3, 2, 3, 4],
    ],
  ] as const)('plays the written route of %s', (_, xml, expected) => {
    const map = musicXmlToTempoMap(xml);
    expect(expandTimeline(map).entries.map((entry) => entry.measureNumber)).toEqual(expected);
  });

  it('uses displayed navigation when sound attributes are absent in a timewise score', () => {
    const xml =
      '<score-timewise xmlns="http://www.musicxml.org/ns/musicxml">' +
      [
        '<direction><direction-type><words>Fine</words></direction-type></direction>',
        '',
        '<direction><direction-type><words>Da Capo al Fine</words></direction-type></direction>',
      ]
        .map((mark) => '<measure><part id="p">' + mark + '</part></measure>')
        .join('') +
      '</score-timewise>';
    const map = musicXmlToTempoMap(xml);
    expect(expandTimeline(map).entries.map((entry) => entry.measureNumber)).toEqual([1, 2, 3, 1]);
  });

  it('keeps explicit pass lists and rejects unrepresentable ending ranges before expanding them', () => {
    const xml = score([
      repeatStart,
      '<barline><ending type="start" number="1-2"/><ending type="stop"/></barline>' +
        '<barline><repeat direction="backward" times="3"/></barline>',
      '<barline><ending type="start" number="3"/><ending type="discontinue"/></barline>',
    ]);
    const map = musicXmlToTempoMap(xml);
    expect(expandTimeline(map).entries.map((entry) => entry.measureNumber)).toEqual([
      1, 2, 1, 2, 1, 3,
    ]);
    const warnings: string[] = [];
    musicXmlToTempoMap(xml.replace('1-2', '1-9999999999'), 'test', (message) =>
      warnings.push(message),
    );
    expect(warnings.join(' ')).toContain('반복 괄호 회차');
  });

  it('schedules the correct accompaniment note at each first and second ending', () => {
    const document = new DOMParser().parseFromString(volta, 'application/xml');
    const steps = ['C', 'D', 'E', 'F'];
    for (const [index, measure] of [...document.querySelectorAll('measure')].entries()) {
      measure.insertAdjacentHTML(
        'afterbegin',
        '<attributes><divisions>1</divisions></attributes>' +
          '<note><pitch><step>' +
          steps[index] +
          '</step><octave>4</octave></pitch><duration>1</duration></note>',
      );
    }
    const xml = new XMLSerializer().serializeToString(document);
    const map = musicXmlToTempoMap(xml);
    const timeline = expandTimeline(map);
    const tones = buildAccompanimentTones(map, timeline, {
      parts: parseMusicXmlAccompaniment(xml).parts,
      measureNumberOffset: 0,
    });
    expect(tones.map((tone) => tone.midi)).toEqual([60, 62, 64, 60, 62, 65]);
    expect(tones.map((tone) => tone.timeSec)).toEqual(
      timeline.entries.map((entry) => entry.startTimeSec),
    );
  });

  it('warns instead of guessing from conflicting words or a pass-specific graphical marker', () => {
    const xml = score([
      '<direction><direction-type><segno/></direction-type><sound segno="s" time-only="2"/></direction>',
      '<direction><direction-type><words>D.C. or D.S.</words></direction-type></direction>',
      '<sound dalsegno="s"/>',
    ]);
    const warnings: string[] = [];
    expect(musicXmlToTempoMap(xml, 'test', (m) => warnings.push(m)).jumps).toEqual([]);
    expect(warnings.join(' ')).toMatch(/문구/);
    expect(warnings.join(' ')).toMatch(/회차/);
  });

  it('ignores incompatible jumps placed in separate directions on the same bar', () => {
    const xml = score([
      '<sound segno="a"/>',
      '<direction><sound dacapo="yes"/></direction><direction><sound dalsegno="a"/></direction>',
    ]);
    const warnings: string[] = [];
    expect(musicXmlToTempoMap(xml, 'test', (m) => warnings.push(m)).jumps).toEqual([]);
    expect(warnings.join(' ')).toContain('함께 지정');
  });

  it('reports ambiguous targets and pass-conditional commands without executing a guessed jump', () => {
    const warnings: string[] = [];
    const map = musicXmlToTempoMap(ambiguous, 'test', (message) => warnings.push(message));
    expect(map.jumps).toEqual([]);
    expect(warnings.join(' ')).toMatch(/Segno/);
    expect(warnings.join(' ')).toMatch(/Coda/);
    expect(warnings.join(' ')).toMatch(/회차/);
    expect(warnings.join(' ')).toMatch(/forward-repeat/);
  });
});
