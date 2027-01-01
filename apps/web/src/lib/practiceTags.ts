function sharedTagError(tags: readonly string[]): string | undefined {
  if (tags.length > 8) return '태그는 8개까지 저장할 수 있습니다.';
  if (tags.some((tag) => Array.from(tag).length > 32)) return '태그 하나를 32자 이내로 입력하세요.';
  return undefined;
}

export function formatSharedTags(tags: readonly string[]): string {
  return tags
    .map((tag) => (/[",]/.test(tag) ? '"' + tag.replaceAll('"', '""') + '"' : tag))
    .join(', ');
}

export function readPracticeTags(input: string) {
  const result = new Set<string>();
  let current = '';
  let quoted = false;
  const finish = () => {
    const tag = current.trim();
    if (tag) result.add(tag);
    current = '';
  };
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (char === '"' && quoted && input[i + 1] === '"') {
      current += '"';
      i++;
    } else if (char === '"' && (quoted || !current.trim())) {
      quoted = !quoted;
    } else if (char === ',' && !quoted) {
      finish();
    } else {
      current += char;
    }
  }
  finish();
  const tags = [...result];
  return { tags, error: quoted ? '태그를 감싼 따옴표를 닫아 주세요.' : undefined };
}

export function readSharedTags(input: string) {
  const { tags, error } = readPracticeTags(input);
  return { tags, error: error ?? sharedTagError(tags) };
}

export function parsePracticeTags(input: string) {
  const result = readPracticeTags(input);
  if (result.error) throw new Error(result.error);
  return result.tags;
}
