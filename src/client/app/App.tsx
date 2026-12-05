import { BrowserRouter } from "react-router-dom";
import { AppRoutes } from "./AppRoutes.js";

export function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
