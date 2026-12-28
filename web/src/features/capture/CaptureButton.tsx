import { type ChangeEvent, lazy, Suspense, useRef, useState } from "react";
import { CameraIcon, ImageIcon } from "../../ui/icons";
import type { Box } from "./box";
import { type ChatPicture, grabOtherScreen, pictureOfCanvas } from "./chatPicture";
import { tuckChat } from "./landPicture";
import "./capture.css";

const CaptureOverlay = lazy(() => import("./CaptureOverlay").then((module) => ({ default: module.CaptureOverlay })));

export interface CaptureButtonProps {
  readonly surface: "desktop" | "phone";
  readonly disabled: boolean;
  readonly onTake: (picture: ChatPicture, from: Box) => void;
  readonly onGrab: (picture: ChatPicture) => void;
  readonly onFile: (file: File) => void;
  readonly onFail: (message: string) => void;
}

export function CaptureButton({ surface, disabled, onTake, onGrab, onFile, onFail }: CaptureButtonProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [choosing, setChoosing] = useState(false);
  const phone = surface === "phone";
  const label = phone ? "그림 넣기" : "캡처 넣기";

  const comeBack = () => {
    setChoosing(false);
    tuckChat(buttonRef.current, false);
  };

  const grab = async () => {
    setChoosing(false);
    try {
      const canvas = await grabOtherScreen();
      if (canvas === null) comeBack();
      else onGrab(pictureOfCanvas(canvas, "다른 화면"));
    } catch {
      comeBack();
      onFail("화면을 찍지 못했습니다");
    }
  };

  const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) onFile(file);
  };

  return (
    <>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden aria-label="채팅에 넣을 그림" onChange={pickFile} />
      <button
        ref={buttonRef}
        type="button"
        className="ch-ico ch-capture"
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={() => {
          if (phone) {
            fileRef.current?.click();
            return;
          }
          setChoosing(true);
          tuckChat(buttonRef.current, true);
        }}
      >
        {phone ? <ImageIcon size={20} /> : <CameraIcon size={18} />}
      </button>
      {choosing && (
        <Suspense fallback={null}>
          <CaptureOverlay
            onTake={(picture, from) => {
              setChoosing(false);
              onTake(picture, from);
            }}
            onOtherScreen={() => void grab()}
            onFile={() => {
              comeBack();
              fileRef.current?.click();
            }}
            onFail={() => {
              comeBack();
              onFail("화면을 그림으로 만들지 못했습니다. 다른 화면으로 찍어 주세요");
            }}
            onClose={comeBack}
          />
        </Suspense>
      )}
    </>
  );
}
