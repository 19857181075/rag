import { HashRouter, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { ChatPage } from "./pages/ChatPage";
import { DashboardPage } from "./pages/DashboardPage";
import { DocumentDetailPage } from "./pages/DocumentDetailPage";
import { DocumentsPage } from "./pages/DocumentsPage";
import { KnowledgeBasesPage } from "./pages/KnowledgeBasesPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { QAPage } from "./pages/QAPage";
import { RetrievalLabPage } from "./pages/RetrievalLabPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TagsPage } from "./pages/TagsPage";
import { AppProvider } from "./state/AppContext";
import { ToastProvider } from "./state/ToastContext";

export function App() {
  return (
    <HashRouter>
      <ToastProvider>
        <AppProvider>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<DashboardPage />} />
              <Route path="chat" element={<ChatPage />} />
              <Route path="chat/:sessionId" element={<ChatPage />} />
              <Route path="retrieval" element={<RetrievalLabPage />} />
              <Route path="documents" element={<DocumentsPage />} />
              <Route path="documents/:documentId" element={<DocumentDetailPage />} />
              <Route path="qa" element={<QAPage />} />
              <Route path="tags" element={<TagsPage />} />
              <Route path="knowledge-bases" element={<KnowledgeBasesPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </AppProvider>
      </ToastProvider>
    </HashRouter>
  );
}
