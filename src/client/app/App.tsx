import { BrowserRouter, Route, Routes } from "react-router-dom";
import { OverviewPage } from "../routes/OverviewPage.js";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<OverviewPage />} />
      </Routes>
    </BrowserRouter>
  );
}
