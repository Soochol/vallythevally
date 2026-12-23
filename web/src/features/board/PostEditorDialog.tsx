import { type ChangeEvent, type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  BOARD_CATEGORIES,
  type BoardCategoryId,
  COMMUNITY_DISCLAIMER,
  createPost,
  type ImageItem,
  type PostItem,
  uploadCommunityImage,
} from "../../api/community";
import { ApiRequestError, getJson } from "../../api/http";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon, ImageIcon } from "../../ui/icons";
import { Segmented } from "../ui/Segmented";
import { TextLimitCount } from "../ui/TextLimitCount";

const TITLE_MAX = 60;
const BODY_MAX = 5000;
const MAX_SYMBOLS = 3;
const MAX_IMAGES = 4;
const SYMBOL_CODE = /^[0-9A-Za-z]{6}$/;
const CATEGORY_OPTIONS = BOARD_CATEGORIES.map(({ id, label }) => ({ value: id, label }));

interface PostEditorDialogProps {
  readonly open: boolean;
  readonly initialSymbol?: string;
  readonly onClose: () => void;
  readonly onCreated: (post: PostItem) => void;
}

export function PostEditorDialog({ open, initialSymbol, onClose, onCreated }: PostEditorDialogProps) {
  const titleId = useId();
  const [category, setCategory] = useState<BoardCategoryId>("analysis");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [symbols, setSymbols] = useState<readonly string[]>(() => (initialSymbol ? [initialSymbol] : []));
  const [symbolQuery, setSymbolQuery] = useState("");
  const [symbolMatches, setSymbolMatches] = useState<readonly SymbolInfo[]>([]);
  const [images, setImages] = useState<readonly ImageItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setCategory("analysis");
    setTitle("");
    setBody("");
    setSymbols(initialSymbol ? [initialSymbol] : []);
    setSymbolQuery("");
    setSymbolMatches([]);
    setImages([]);
    setError(null);
  }, [open, initialSymbol]);

  if (!open) return null;

  const handleSymbolSearch = async (query: string) => {
    setSymbolQuery(query);
    const trimmed = query.trim();
    if (trimmed === "") {
      setSymbolMatches([]);
      return;
    }
    try {
      const rows = await getJson<SymbolInfo[]>(`/api/symbols?q=${encodeURIComponent(trimmed)}`);
      setSymbolMatches(rows.slice(0, 6));
    } catch {
      setSymbolMatches([]);
    }
  };

  const addSymbol = (code: string) => {
    const clean = code.trim().toUpperCase();
    if (!clean || symbols.includes(clean) || symbols.length >= MAX_SYMBOLS) return;
    setSymbols([...symbols, clean]);
    setSymbolQuery("");
    setSymbolMatches([]);
  };

  const removeSymbol = (code: string) => {
    setSymbols(symbols.filter((item) => item !== code));
  };

  const handleImagePick = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;
    const remaining = MAX_IMAGES - images.length;
    if (remaining <= 0) return;
    setUploading(true);
    setError(null);
    try {
      const next: ImageItem[] = [];
      for (const file of files.slice(0, remaining)) {
        next.push(await uploadCommunityImage(file));
      }
      setImages((prev) => [...prev, ...next]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "이미지를 올리지 못했습니다");
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanTitle = title.trim();
    const cleanBody = body.trim();
    if (!cleanTitle || !cleanBody) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await createPost({
        kind: "analysis",
        category,
        title: cleanTitle,
        body: cleanBody,
        symbols,
        imageIds: images.map((img) => img.id),
      });
      onCreated(res.post);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "글을 등록하지 못했습니다");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogFrame
      labelledBy={titleId}
      width="w-[min(640px,calc(100vw-32px))]"
      panelClassName="board-editor"
      onClose={submitting ? () => {} : onClose}
    >
      <div className="ui-dialog-head">
        <h2 id={titleId}>글쓰기</h2>
        <Segmented
          label="글 분류"
          variant="bare"
          size="sm"
          options={CATEGORY_OPTIONS}
          value={category}
          onChange={(next) => setCategory(next)}
        />
        <div className="board-spacer" />
        <button type="button" className="icon-btn" aria-label="닫기" disabled={submitting} onClick={onClose}>
          <CloseIcon size={14} />
        </button>
      </div>

      <form className="board-editor-form" onSubmit={(event) => void handleSubmit(event)}>
        <div className="board-editor-body">
          <div className="board-editor-line">
            <input
              type="text"
              className="board-editor-title"
              maxLength={TITLE_MAX}
              value={title}
              aria-label="제목"
              placeholder="제목"
              onChange={(event) => {
                setTitle(event.target.value);
                if (error !== null) setError(null);
              }}
            />
            <TextLimitCount length={title.length} max={TITLE_MAX} />
          </div>

          <div className="board-editor-line board-editor-symbols">
            {symbols.map((code) => (
              <span key={code} className="board-symbol-tag num">
                <span>{code}</span>
                <button
                  type="button"
                  className="board-symbol-tag-remove"
                  aria-label={`${code} 제거`}
                  onClick={() => removeSymbol(code)}
                >
                  <CloseIcon size={10} />
                </button>
              </span>
            ))}
            {symbols.length < MAX_SYMBOLS && (
              <input
                type="text"
                className="board-editor-symbol-input"
                value={symbolQuery}
                aria-label="관련 종목"
                placeholder={`관련 종목 (${MAX_SYMBOLS}개까지)`}
                onChange={(event) => void handleSymbolSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && SYMBOL_CODE.test(symbolQuery.trim())) {
                    event.preventDefault();
                    addSymbol(symbolQuery.trim());
                  }
                }}
              />
            )}
            {SYMBOL_CODE.test(symbolQuery.trim()) && (
              <button type="button" className="btn btn-sm" onClick={() => addSymbol(symbolQuery.trim())}>
                추가
              </button>
            )}
          </div>
          {symbolMatches.length > 0 && (
            <div className="board-symbol-suggestions">
              {symbolMatches.map((row) => (
                <button
                  key={row.code}
                  type="button"
                  className="board-symbol-suggestion"
                  onClick={() => addSymbol(row.code)}
                >
                  <span>{row.name}</span>
                  <span className="board-symbol-suggestion-code num">{row.code}</span>
                </button>
              ))}
            </div>
          )}

          <textarea
            className="board-editor-textarea"
            rows={8}
            maxLength={BODY_MAX}
            value={body}
            aria-label="내용"
            placeholder="내용을 입력하세요"
            onChange={(event) => {
              setBody(event.target.value);
              if (error !== null) setError(null);
            }}
          />

          {images.length > 0 && (
            <div className="board-editor-images">
              {images.map((img) => (
                <div key={img.id} className="board-editor-thumb-wrap">
                  <img src={img.url} alt="첨부 이미지" className="board-editor-thumb" />
                  <button
                    type="button"
                    className="icon-btn board-editor-thumb-remove"
                    aria-label="이미지 삭제"
                    onClick={() => setImages(images.filter((item) => item.id !== img.id))}
                  >
                    <CloseIcon size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {error !== null && <p role="alert" className="board-error">{error}</p>}
        </div>

        <div className="ui-dialog-foot board-editor-foot">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            className="sr-only"
            onChange={(event) => void handleImagePick(event)}
          />
          <button
            type="button"
            className="btn-ghost"
            disabled={uploading || images.length >= MAX_IMAGES}
            onClick={() => fileInputRef.current?.click()}
          >
            <ImageIcon size={14} />
            <span>{uploading ? "올리는 중" : "그림 추가"}</span>
          </button>
          {images.length > 0 && (
            <span className="ui-text-limit num">
              {images.length}/{MAX_IMAGES}
            </span>
          )}
          <p className="board-disclaimer">{COMMUNITY_DISCLAIMER}</p>
          <TextLimitCount length={body.length} max={BODY_MAX} />
          <button type="button" className="btn-ghost board-editor-cancel" disabled={submitting} onClick={onClose}>취소</button>
          <button
            type="submit"
            className="btn-primary"
            disabled={submitting || uploading || title.trim() === "" || body.trim() === ""}
          >
            {submitting ? "등록 중" : "등록"}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}
