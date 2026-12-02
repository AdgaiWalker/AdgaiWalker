import { ModalDialog } from "../../components/ModalDialog";

interface ContentDetailDialogsProps {
  slug: string;
  deleteOpen: boolean;
  onCloseDelete: () => void;
  deletePending: boolean;
  onConfirmDelete: () => Promise<void>;
  isTrackedOnSite: boolean;
  blocker: { state: string; proceed?: () => void; reset?: () => void };
}

/** 文章编辑页高风险确认弹窗：删除下架与未保存离页拦截。 */
export function ContentDetailDialogs(props: ContentDetailDialogsProps) {
  return (
    <>
      <ModalDialog open={props.deleteOpen} title={props.isTrackedOnSite ? "确认删除并下架？" : "确认删除草稿？"} onClose={props.onCloseDelete}>
        <p style={{ margin: 0 }}>
          {props.isTrackedOnSite
            ? `将删除 ${props.slug} 并触发网站下架（历史版本保留）。`
            : `将删除本地草稿 ${props.slug}，未保存修改无法找回。`}
        </p>
        <div className="action-row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" autoFocus onClick={props.onCloseDelete}>取消</button>
          <button type="button" className="btn btn-danger" disabled={props.deletePending} onClick={() => void props.onConfirmDelete()}>
            {props.deletePending ? "处理中…" : props.isTrackedOnSite ? "确认删除并下架" : "确认删除"}
          </button>
        </div>
      </ModalDialog>

      <ModalDialog open={props.blocker.state === "blocked"} title="有未保存的改动" dismissible={false} onClose={() => props.blocker.reset?.()}>
        <p style={{ margin: 0 }}>离开当前页面将丢失刚写的内容。</p>
        <div className="action-row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" onClick={() => props.blocker.proceed?.()}>放弃并离开</button>
          <button type="button" className="btn btn-primary" autoFocus onClick={() => props.blocker.reset?.()}>留下继续编辑</button>
        </div>
      </ModalDialog>
    </>
  );
}
