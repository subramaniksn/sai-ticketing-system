import axios from "axios";

const configuredBaseUrl = process.env.REACT_APP_API_BASE_URL;
const isBrowserOnLocalhost =
  typeof window !== "undefined" &&
  (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
const pointsAtLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(
  configuredBaseUrl || ""
);

// A local .env must not bake localhost into a production bundle. When the app
// is served from the real domain, prefer the same-origin /api path.
const API_BASE_URL =
  configuredBaseUrl && (!pointsAtLocalhost || isBrowserOnLocalhost)
    ? configuredBaseUrl
    : "/api";

const API = axios.create({
  baseURL: API_BASE_URL
});

/* ✅ Attach Token Automatically */
API.interceptors.request.use((req) => {
  const token = localStorage.getItem("token");
  if (token) {
    req.headers.Authorization = `Bearer ${token}`;
  }
  return req;
});

export default API;
