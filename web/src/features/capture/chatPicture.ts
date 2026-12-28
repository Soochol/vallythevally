import { type Box, fitWithin, type Point } from "./box";
import type { ScreenPicture } from "./screenPicture";

const MAX_EDGE_PX = 1600;
const MAX_BYTES = 2 * 1024 * 1024;
const QUALITIES = [0.92, 0.8, 0.6, 0.4] as const;
const SETTLE_MS = 300;
const LINE_PX = 3;
const ARROW_HEAD_PX = 14;
const ARROW_SPREAD = 0.5;
const COVER_COLOR = "#20252d";
const FULL_WIDTH_PX = 1200;

export const INK_COLORS = [
  { name: "빨강", value: "#f04452" },
  { name: "파랑", value: "#3182f6" },
  { name: "노랑", value: "#ffc342" },
] as const;

export type Mark =
  | { readonly kind: "arrow"; readonly from: Point; readonly to: Point; readonly color: string }
  | { readonly kind: "pen"; readonly points: readonly Point[]; readonly color: string }
  | { readonly kind: "cover"; readonly box: Box };

export interface ChatPicture {
  readonly name: string;
  readonly masked: HTMLCanvasElement;
  readonly open: HTMLCanvasElement | null;
  readonly hidesAmounts: boolean;
  readonly symbolToken: string | null;
  readonly tagsSymbol: boolean;
  readonly checkAccount: boolean;
  readonly unit: number;
  readonly crop: Box;
  readonly marks: readonly Mark[];
}

export const wholeOf = (canvas: HTMLCanvasElement): Box => ({ x: 0, y: 0, width: canvas.width, height: canvas.height });

export const shownCanvas = (picture: ChatPicture): HTMLCanvasElement =>
  picture.hidesAmounts || picture.open === null ? picture.masked : picture.open;

export function pictureOfScreen(shot: ScreenPicture, target: { readonly name: string; readonly symbolToken: string | null }): ChatPicture {
  return {
    name: target.name,
    masked: shot.masked,
    open: shot.open,
    hidesAmounts: true,
    symbolToken: target.symbolToken,
    tagsSymbol: target.symbolToken !== null,
    checkAccount: false,
    unit: shot.pixelRatio,
    crop: wholeOf(shot.masked),
    marks: [],
  };
}

export function pictureOfCanvas(canvas: HTMLCanvasElement, name: string): ChatPicture {
  return {
    name,
    masked: canvas,
    open: null,
    hidesAmounts: false,
    symbolToken: null,
    tagsSymbol: false,
    checkAccount: true,
    unit: Math.max(1, canvas.width / FULL_WIDTH_PX),
    crop: wholeOf(canvas),
    marks: [],
  };
}

export async function pictureOfFile(file: File): Promise<ChatPicture> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = contextOf(canvas);
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
    return pictureOfCanvas(canvas, file.name || "붙여넣은 그림");
  } finally {
    bitmap.close();
  }
}

function contextOf(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("canvas");
  return context;
}

function drawMark(context: CanvasRenderingContext2D, mark: Mark, unit: number): void {
  if (mark.kind === "cover") {
    context.fillStyle = COVER_COLOR;
    context.fillRect(mark.box.x, mark.box.y, mark.box.width, mark.box.height);
    return;
  }
  context.strokeStyle = mark.color;
  context.lineWidth = LINE_PX * unit;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  if (mark.kind === "pen") {
    for (const [index, point] of mark.points.entries()) {
      if (index === 0) context.moveTo(point.x, point.y);
      else context.lineTo(point.x, point.y);
    }
  } else {
    const angle = Math.atan2(mark.to.y - mark.from.y, mark.to.x - mark.from.x);
    const head = ARROW_HEAD_PX * unit;
    context.moveTo(mark.from.x, mark.from.y);
    context.lineTo(mark.to.x, mark.to.y);
    context.moveTo(mark.to.x - head * Math.cos(angle + ARROW_SPREAD), mark.to.y - head * Math.sin(angle + ARROW_SPREAD));
    context.lineTo(mark.to.x, mark.to.y);
    context.lineTo(mark.to.x - head * Math.cos(angle - ARROW_SPREAD), mark.to.y - head * Math.sin(angle - ARROW_SPREAD));
  }
  context.stroke();
}

export function drawPicture(canvas: HTMLCanvasElement, picture: ChatPicture, size: { readonly width: number; readonly height: number }): void {
  canvas.width = size.width;
  canvas.height = size.height;
  const context = contextOf(canvas);
  const { crop } = picture;
  context.imageSmoothingQuality = "high";
  context.scale(size.width / crop.width, size.height / crop.height);
  context.translate(-crop.x, -crop.y);
  context.drawImage(shownCanvas(picture), 0, 0);
  for (const mark of picture.marks) drawMark(context, mark, picture.unit);
}

const encode = (canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, type, quality));

export async function encodePicture(picture: ChatPicture): Promise<Blob> {
  const canvas = document.createElement("canvas");
  drawPicture(canvas, picture, fitWithin(picture.crop.width, picture.crop.height, MAX_EDGE_PX, MAX_EDGE_PX));
  for (const quality of QUALITIES) {
    const webp = await encode(canvas, "image/webp", quality);
    const blob = webp?.type === "image/webp" ? webp : await encode(canvas, "image/jpeg", quality);
    if (blob !== null && blob.size <= MAX_BYTES) return blob;
  }
  throw new Error("too large");
}

export const fileOf = (data: DataTransfer): File | null => [...data.files].find((file) => file.type.startsWith("image/")) ?? null;

export const canGrabScreen = (): boolean => typeof navigator.mediaDevices?.getDisplayMedia === "function";

export async function grabOtherScreen(): Promise<HTMLCanvasElement | null> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "window" }, audio: false });
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError") return null;
    throw error;
  }
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    contextOf(canvas).drawImage(video, 0, 0);
    return canvas;
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}
