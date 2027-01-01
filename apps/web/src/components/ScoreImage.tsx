import { useEffect, useRef } from 'react';

export function ScoreImage({
  blob,
  name,
  onRender,
}: {
  blob: Blob;
  name: string;
  onRender?: (blob: Blob, success: boolean) => void;
}) {
  const imageRef = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const image = imageRef.current;
    if (!image) return;
    const url = URL.createObjectURL(blob);
    const loaded = () => onRender?.(blob, true);
    const failed = () => onRender?.(blob, false);
    image.addEventListener('load', loaded);
    image.addEventListener('error', failed);
    image.src = url;
    return () => {
      image.removeEventListener('load', loaded);
      image.removeEventListener('error', failed);
      image.removeAttribute('src');
      URL.revokeObjectURL(url);
    };
  }, [blob, onRender]);
  return <img ref={imageRef} className="score-image" alt={name} draggable={false} />;
}
