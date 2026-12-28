import { type Ref, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { fitWithin } from "./box";
import { type ChatPicture, drawPicture } from "./chatPicture";

export interface PictureCanvasProps {
  readonly ref?: Ref<HTMLCanvasElement>;
  readonly picture: ChatPicture;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly maxScale?: number;
}

export function PictureCanvas({ ref, picture, maxWidth, maxHeight, maxScale = 1 }: PictureCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useImperativeHandle(ref, () => canvasRef.current!);
  const size = fitWithin(picture.crop.width, picture.crop.height, maxWidth, maxHeight, maxScale / picture.unit);

  useLayoutEffect(() => {
    const ratio = Math.min(window.devicePixelRatio, picture.crop.width / size.width);
    drawPicture(canvasRef.current!, picture, {
      width: Math.max(1, Math.round(size.width * ratio)),
      height: Math.max(1, Math.round(size.height * ratio)),
    });
  }, [picture, size.width, size.height]);

  return <canvas ref={canvasRef} className="cap-picture" style={{ width: size.width, height: size.height }} />;
}
