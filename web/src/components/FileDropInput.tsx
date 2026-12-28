import { useEffect, useId, useRef, useState } from 'react';
import { formatBytes } from '../protocol/filename';
import { IconFolder, IconTrash, IconUpload } from './Icons';

interface FileDropInputProps {
  id?: string;
  label: string;
  hint?: string;
  accept?: string;
  multiple?: boolean;
  file?: File | null;
  onChange?: (file: File | null) => void;
  onFilesSelect?: (files: File[]) => void;
}

export function FileDropInput({
  id,
  label,
  hint = '支持点击选择或直接将文件拖拽到此区域',
  accept,
  multiple = false,
  file = null,
  onChange,
  onFilesSelect
}: FileDropInputProps) {
  const autoId = useId();
  const inputId = id || autoId;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!file && inputRef.current) {
      inputRef.current.value = '';
    }
  }, [file]);

  const emitSelected = (list: FileList | null) => {
    const arr = Array.from(list || []);
    if (multiple && onFilesSelect) {
      if (arr.length > 0) onFilesSelect(arr);
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    onChange?.(arr[0] || null);
  };

  const handleClear = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (inputRef.current) inputRef.current.value = '';
    onChange?.(null);
  };

  return (
    <div className="field">
      <label htmlFor={inputId}>{label}</label>
      <div
        className={`file-picker-box ${dragging ? 'dragging' : ''} ${file ? 'has-file' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          emitSelected(e.dataTransfer.files);
        }}
        onClick={() => inputRef.current?.click()}
      >
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          accept={accept}
          multiple={multiple}
          className="visually-hidden"
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => emitSelected(e.target.files)}
        />

        <span className="file-picker-icon" aria-hidden="true">
          {file ? <IconFolder size={18} /> : <IconUpload size={18} />}
        </span>

        <div className="file-picker-meta">
          <div className="file-picker-title">
            {file ? file.name : '点击选择文件，或拖拽到此处'}
          </div>
          <div className="file-picker-sub">
            {file ? `${formatBytes(file.size)} · 已就绪` : hint}
          </div>
        </div>

        <div className="file-picker-actions">
          <span className="btn btn-secondary btn-sm" style={{ pointerEvents: 'none' }}>
            {file ? '更换' : '选择'}
          </span>
          {file && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label="移除已选文件"
              onClick={handleClear}
            >
              <IconTrash size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
