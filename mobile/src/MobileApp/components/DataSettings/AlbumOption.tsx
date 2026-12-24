import { useState } from 'react'
import { albumPreference, setAlbumPreference } from '../../../data/image-album'

export function AlbumOption({ disabled }: { disabled: boolean }) {
  const [mode, setMode] = useState(albumPreference)
  function save(enabled: boolean) {
    setAlbumPreference(enabled)
    setMode(albumPreference())
  }

  return (
    <div className="album-option">
      <label className="check">
        <input
          type="checkbox"
          checked={mode === 'on'}
          disabled={disabled}
          aria-describedby="album-note"
          onChange={(event) => save(event.target.checked)}
        />
        生成长图时自动保存至系统相簿
      </label>
      <p className="muted" id="album-note">
        原图始终保留在归档目录。相簿中的副本可能随系统设置同步到云端。
      </p>
      {(mode === 'unavailable' || mode === 'paused') && (
        <p role="alert">
          {mode === 'paused' ? '设置未保存，本次已暂停自动存入相簿。' : '无法读取相簿设置，当前仅保存至归档目录。'}
          <button disabled={disabled} onClick={() => save(false)}>仅保存至归档目录</button>
        </p>
      )}
    </div>
  )
}
