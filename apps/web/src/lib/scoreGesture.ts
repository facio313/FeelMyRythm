interface Sample {
  clientX: number;
  clientY: number;
  pointerId: number;
  timeStamp: number;
}

export interface ScorePoint {
  x: number;
  y: number;
}

export function surfacePoint(
  event: Pick<Sample, 'clientX' | 'clientY'>,
  bounds: DOMRect,
): ScorePoint {
  return {
    x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
    y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
  };
}

/** One active contact. A second contact invalidates a tap, but cannot take over a pen stroke. */
export class ScoreGesture {
  private active?: {
    id: number;
    x: number;
    y: number;
    start: number;
    draw: boolean;
    valid: boolean;
  };

  get id() {
    return this.active?.id;
  }

  begin(event: Sample, draw: boolean): boolean {
    if (this.active) {
      if (!this.active.draw) this.active.valid = false;
      return false;
    }
    this.active = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      start: event.timeStamp,
      draw,
      valid: true,
    };
    return true;
  }

  move(point: Sample) {
    const active = this.active;
    if (
      active &&
      point.pointerId === active.id &&
      !active.draw &&
      Math.hypot(point.clientX - active.x, point.clientY - active.y) > 10
    )
      active.valid = false;
  }

  finish(event: Sample): boolean {
    const active = this.active;
    if (!active || event.pointerId !== active.id) return false;
    this.move(event);
    this.cancel();
    return active.valid && (active.draw || event.timeStamp - active.start <= 450);
  }

  cancel() {
    delete this.active;
  }
}

export function penSamples(
  previous: ScorePoint[],
  samples: readonly Sample[],
  bounds: DOMRect,
): ScorePoint[] {
  const added: ScorePoint[] = [];
  let last = previous.at(-1);
  for (const sample of samples) {
    const point = surfacePoint(sample, bounds);
    if (
      last &&
      Math.hypot((last.x - point.x) * bounds.width, (last.y - point.y) * bounds.height) < 0.75
    )
      continue;
    added.push(point);
    last = point;
  }
  return added.length ? [...previous, ...added] : previous;
}

export function boundaryAt(
  point: ScorePoint,
  rect: { x: number; y: number; w: number; h: number },
  height: number,
) {
  if (height <= 0 || point.y < rect.y - 6 / height || point.y > rect.y + rect.h + 6 / height)
    return;
  const fraction = (point.x - rect.x) / rect.w;
  if (fraction > 0.02 && fraction < 0.98) return fraction;
}

export async function ensureDecodableImage(blob: Blob, signal: AbortSignal): Promise<void> {
  const image = new Image();
  const url = URL.createObjectURL(blob);
  const abort = () => image.removeAttribute('src');
  try {
    signal.throwIfAborted?.();
    signal.addEventListener('abort', abort, { once: true });
    image.src = url;
    await image.decode();
    if (image.naturalWidth < 1 || image.naturalHeight < 1) throw new Error('Empty bitmap');
  } catch {
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    throw new Error(
      '이 기기에서 사진을 열 수 없습니다. JPEG 또는 PNG로 변환해 다시 선택해 주세요.',
    );
  } finally {
    signal.removeEventListener('abort', abort);
    abort();
    URL.revokeObjectURL(url);
  }
}
