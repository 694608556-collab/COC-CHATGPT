import { SystemMessage } from '../SystemMessage'

/**
 * 首次启动或授权失效的硬门禁，不提供静默默认目录。
 * @param props - 操作状态、原目录名称和用户选择事件。
 * @returns 目录确认界面。
 */
export function ArchiveGate(props: { busy: boolean; label: string; onChoose(): void }) {
  return (
    <section className="panel onboarding">
      <span className="badge">首次使用 · 保存位置</span>
      <h1>先确认你的归档文件夹</h1>
      <p>备份与导出文件保存在你选择的普通共享文件夹，可以用手机“我的文件”访问，不需要 root。</p>
      <p>建议在 Download 或 Documents 中新建“COC跑团记录簿”子文件夹，也可选择存储卡上的专用文件夹。</p>
      {props.label !== '尚未选择' && (
        <SystemMessage kind="warning" message={'原位置“' + props.label + '”当前不可读写，请重新确认。'} />
      )}
      <button className="primary" disabled={props.busy} onClick={props.onChoose}>
        {props.busy ? '正在确认…' : '选择并确认保存位置'}
      </button>
      <p className="muted">取消不会配置成功。内部数据库由应用管理；卸载前请导出备份，并另存跑团档案。</p>
    </section>
  )
}
