import { describe, expect, it } from 'vitest';
import { formatSharedTags, readPracticeTags, readSharedTags } from './practiceTags';

describe('shared practice tags', () => {
  it('round trips labels from the server without splitting a literal comma or dropping quotes', () => {
    const names = ['1, 2악장', 'A"반', '"솔로"', '봄 합주'];
    expect(readSharedTags(formatSharedTags(names))).toEqual({ tags: names, error: undefined });
    expect(readSharedTags('합주,  느리게, 합주, ,')).toEqual({
      tags: ['합주', '느리게'],
      error: undefined,
    });
  });
  it('counts Unicode characters before submitting and reports incomplete quoted input', () => {
    expect(readSharedTags('🎻'.repeat(32)).error).toBeUndefined();
    expect(readSharedTags('🎻'.repeat(33)).error).toContain('32자');
    expect(readSharedTags('a,b,c,d,e,f,g,h,i').error).toContain('8개');
    expect(readSharedTags('"두, 악장').error).toContain('따옴표');
  });
});

it('round trips quotes and displayed hashes without applying the group size limit to device tags', () => {
  const tags = ['1, 2악장', '별명 "솔로"', '합주', '#합주', '1', '2', '3', '4', '5'];
  expect(readPracticeTags(formatSharedTags(tags))).toEqual({ tags, error: undefined });
  expect(readPracticeTags('"미완성, 태그').error).toContain('따옴표');
});
