import { useState } from "react";
import type { ImageItem } from "../../api/community";
import { fitWithin } from "../capture/box";
import { ImageLightbox } from "../requests/ImageLightbox";

const SHOWN_EDGE_PX = 240;

export function ChatImage({ image, authorName }: { readonly image: ImageItem; readonly authorName: string }) {
  const [enlarged, setEnlarged] = useState(false);
  const shown = fitWithin(image.width, image.height, SHOWN_EDGE_PX, SHOWN_EDGE_PX);
  return (
    <>
      <button
        type="button"
        className="ch-img"
        aria-label="그림 크게 보기"
        onClick={(event) => {
          event.stopPropagation();
          setEnlarged(true);
        }}
      >
        <img src={image.url} width={shown.width} height={shown.height} alt={`${authorName} 님이 올린 그림`} />
      </button>
      {enlarged && <ImageLightbox image={image} onClose={() => setEnlarged(false)} />}
    </>
  );
}
