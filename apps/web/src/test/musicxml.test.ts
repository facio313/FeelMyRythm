import { describe, expect, it } from 'vitest';
import { Blob as NodeBlob } from 'node:buffer';
import tempoPickup from '../../../server/tests/fixtures/musicxml/tempo-pickup.musicxml?raw';
import { expandTimeline } from '@feelmyrythm/core';
import { strToU8, zipSync } from 'fflate';
import { musicXmlToTempoMap, readMusicXml } from '../lib/musicxml';

const fixture = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Music</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <direction><sound tempo="100"/></direction>
      <barline location="left"><repeat direction="forward"/></barline>
    </measure>
    <measure number="2"/>
    <measure number="3">
      <direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>130</per-minute></metronome></direction-type></direction>
    </measure>
    <measure number="4"><barline location="right"><repeat direction="backward" times="2"/></barline></measure>
  </part>
</score-partwise>`;

describe('MusicXML import', () => {
  const archiveFile = (bytes: Uint8Array, name = 'score.mxl') => {
    const data = new Uint8Array(bytes);
    const file = new File([data], name);
    // jsdom's Blob lacks the browser's arrayBuffer() and text() methods.
    const blob = new NodeBlob([data]);
    Object.defineProperties(file, {
      arrayBuffer: { value: () => blob.arrayBuffer() },
      text: { value: () => blob.text() },
      slice: { value: (start: number, end: number) => blob.slice(start, end) },
    });
    return file;
  };

  it.each([false, true])(
    'reads a .musicmxl alias by its contents (compressed %s)',
    async (compressed) => {
      const bytes = compressed ? zipSync({ 'score.xml': strToU8(fixture) }) : strToU8(fixture);
      expect(await readMusicXml(archiveFile(bytes, 'study.MUSICMXL'))).toBe(fixture);
    },
  );

  it.each([false, true])(
    'reads UTF-8 with an optional BOM and blocks lossy or undeclared UTF-16 (MXL %s)',
    async (compressed) => {
      const xml = fixture.replace('Music</part-name>', '현악기</part-name>');
      const wrap = (bytes: Uint8Array) =>
        compressed
          ? archiveFile(zipSync({ 'score.xml': bytes }))
          : archiveFile(bytes, 'score.musicxml');
      await expect(readMusicXml(wrap(strToU8(xml)))).resolves.toBe(xml);
      await expect(readMusicXml(wrap(strToU8('\ufeff' + xml)))).resolves.toBe(xml);
      await expect(readMusicXml(wrap(new Uint8Array([255, 254, 60, 0, 63, 0])))).rejects.toThrow(
        'UTF-8',
      );
      await expect(readMusicXml(wrap(strToU8(xml.replace('UTF-8', 'UTF-16'))))).rejects.toThrow(
        'UTF-8',
      );
    },
  );
  it.each([
    [
      '<work><work-title>합성 연습</work-title></work><movement-title>둘째 악장</movement-title>',
      '합성 연습',
    ],
    [
      '<work><work-title> </work-title></work><movement-title>둘째 악장</movement-title>',
      '둘째 악장',
    ],
    ['', '불러온 파일'],
  ])('uses the same written title as a project draft for %s', (titles, expected) => {
    const xml = fixture.replace('<part-list>', titles + '<part-list>');
    expect(musicXmlToTempoMap(xml, '불러온 파일').sections[0]?.label).toBe(expected);
  });

  it('rejects a highly compressed score before requesting a project upload', async () => {
    const bytes = zipSync({ 'score.xml': strToU8(' '.repeat(120000) + fixture) });
    await expect(readMusicXml(archiveFile(bytes))).rejects.toThrow('100배');
  });

  it('selects the declared score without inflating unrelated archive entries', async () => {
    const bytes = zipSync({
      'META-INF/container.xml': strToU8(
        '<container><rootfiles><rootfile full-path="scores/main.musicxml"/></rootfiles></container>',
      ),
      'other.xml': strToU8('wrong score'),
      'scores/main.musicxml': strToU8(fixture),
      'unused.bin': strToU8('unrelated attachment'),
    });
    // An unsupported compression method in an unused attachment must not be decoded.
    const view = new DataView(bytes.buffer);
    for (let offset = 0; offset < bytes.length - 46; offset++) {
      if (view.getUint32(offset, true) !== 0x02014b50) continue;
      const nameLength = view.getUint16(offset + 28, true);
      const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
      if (name === 'unused.bin') view.setUint16(offset + 10, 99, true);
    }
    expect(await readMusicXml(archiveFile(bytes))).toBe(fixture);
  });

  it('ignores META-INF XML and accepts uppercase score extensions in container-less archives', async () => {
    const bytes = zipSync({
      'META-INF/metadata.xml': strToU8('<metadata/>'),
      'SCORE.MUSICXML': strToU8(fixture),
    });
    expect(await readMusicXml(archiveFile(bytes))).toBe(fixture);
  });

  it('rejects a missing declared rootfile rather than silently selecting another score', async () => {
    const bytes = zipSync({
      'META-INF/container.xml': strToU8(
        '<container><rootfile full-path="missing.xml"/></container>',
      ),
      'other.xml': strToU8(fixture),
    });
    await expect(readMusicXml(archiveFile(bytes))).rejects.toThrow(
      '지정된 MusicXML 파일이 없습니다',
    );
  });

  it.each([-1, 0, 1])('checks the original file byte limit at 50 MiB %i byte', async (delta) => {
    const xml = fixture.replace('Music</part-name>', '현악기 A</part-name>');
    const file = archiveFile(strToU8(xml), '합주.musicxml');
    // The guard runs on file metadata before reading or decoding the payload.
    Object.defineProperty(file, 'size', { value: 50 * 1024 * 1024 + delta });
    if (delta > 0)
      await expect(readMusicXml(file)).rejects.toThrow(
        '50 MiB(52,428,800바이트) 이하여야 합니다. 현재 52,428,801바이트',
      );
    else await expect(readMusicXml(file)).resolves.toBe(xml);
  });

  it('rejects an oversized XML entry before allocating its decompressed output', async () => {
    const bytes = zipSync({ 'score.xml': strToU8(fixture) });
    const view = new DataView(bytes.buffer);
    for (let offset = 0; offset < bytes.length - 46; offset++) {
      if (view.getUint32(offset, true) === 0x02014b50) {
        view.setUint32(offset + 24, 50 * 1024 * 1024 + 1, true);
        break;
      }
    }
    await expect(readMusicXml(archiveFile(bytes))).rejects.toThrow('압축 해제 크기 제한');
  });

  it('bounds container metadata and rejects malformed metadata', async () => {
    const oversized = zipSync({
      'META-INF/container.xml': strToU8(' '.repeat(64 * 1024 + 1)),
      'score.xml': strToU8(fixture),
    });
    await expect(readMusicXml(archiveFile(oversized))).rejects.toThrow('압축 해제 크기 제한');
    const malformed = zipSync({
      'META-INF/container.xml': strToU8('<container>'),
      'score.xml': strToU8(fixture),
    });
    await expect(readMusicXml(archiveFile(malformed))).rejects.toThrow('container.xml 문법');
  });

  it('creates a deterministic tempo-map draft with changes and repeats', () => {
    const map = musicXmlToTempoMap(fixture, 'Fixture');
    expect(map.totalMeasures).toBe(4);
    expect(map.sections).toHaveLength(2);
    expect(map.sections[0]?.bpm).toBe(100);
    expect(map.sections[1]?.startMeasure).toBe(3);
    expect(map.sections[1]?.bpm).toBe(130);
    expect(map.jumps).toEqual([{ type: 'repeat', startMeasure: 1, endMeasure: 4, times: 2 }]);
    expect(expandTimeline(map).entries).toHaveLength(8);
  });

  it('matches the server fixture in dotted-beat tempo, meter changes and count-in', () => {
    const map = musicXmlToTempoMap(tempoPickup);
    expect(map.anacrusis).toEqual({ beats: 1 });
    expect(map.sections.map((s) => [s.startMeasure, s.endMeasure, s.bpm, s.beatUnit])).toEqual([
      [1, 2, 120, 'quarter'],
      [3, 4, 72, 'dottedQuarter'],
    ]);
    expect(expandTimeline(map).entries.map((m) => m.beats.length)).toEqual([1, 4, 2, 2]);
  });

  it('uses written polyphonic duration for a two-beat pickup and skips an unrepresentable pickup', () => {
    const first =
      '<part><measure implicit="yes"><attributes><divisions>2</divisions></attributes>' +
      '<note><rest/><duration>4</duration></note><backup><duration>4</duration></backup>' +
      '<forward><duration>1</duration></forward><note><rest/><duration>2</duration></note></measure></part>';
    const map = musicXmlToTempoMap(
      '<score-partwise>' + first + '<part><measure/></part></score-partwise>',
    );
    expect(map.anacrusis).toEqual({ beats: 2 });
    const fractional = first.replaceAll('<duration>4</duration>', '<duration>3</duration>');
    expect(
      musicXmlToTempoMap('<score-partwise>' + fractional + '</score-partwise>').anacrusis,
    ).toBeUndefined();
  });

  it('retains quarter-note speed across meter changes and applies compatible metronome units', () => {
    const xml =
      '<score-timewise><measure><part id="P1"><sound tempo="120"/>' +
      '<attributes><time><beats>6</beats><beat-type>8</beat-type></time></attributes></part></measure>' +
      '<measure><part id="P1"><attributes><time><beats>3</beats><beat-type>8</beat-type></time></attributes></part></measure>' +
      '<measure><part id="P1"><attributes><time><beats>2</beats><beat-type>2</beat-type></time></attributes>' +
      '<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute>' +
      '</metronome></direction-type></direction></part></measure></score-timewise>';
    const map = musicXmlToTempoMap(xml);
    expect(map.sections.map((s) => [s.bpm, s.beatUnit, s.accentPattern?.length])).toEqual([
      [80, 'dottedQuarter', 2],
      [240, 'eighth', 3],
      [90, 'quarter', 4],
    ]);
    expect(expandTimeline(map).entries.map((m) => m.beats.length)).toEqual([2, 3, 4]);
  });
});
