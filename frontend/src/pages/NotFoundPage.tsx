import { Link } from "react-router-dom";
import { Icon } from "../components/Icons";

export function NotFoundPage() {
  return (
    <div className="page notfound-page">
      <div className="notfound-mark">404</div>
      <h1>这页标签贴丢了</h1>
      <p>地址不存在，或者对应的内容已经被删除。</p>
      <div className="notfound-actions">
        <Link to="/" className="btn btn-primary">
          <Icon name="dashboard" size={16} /> 回到总览
        </Link>
        <Link to="/chat" className="btn btn-ghost">
          <Icon name="chat" size={16} /> 去问答
        </Link>
      </div>
    </div>
  );
}
