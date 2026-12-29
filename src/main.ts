import './styles/tokens.css';
import './styles/base.css';
import { api } from './api';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('找不到 #app');

// 暫時的首頁；書庫畫面由 TASK-026 取代。
const title = document.createElement('h1');
title.textContent = '電子書';
app.append(title);

// 尚未解鎖時會顯示解鎖對話框；離線或失敗不影響本機內容。同步完成後由 TASK-018 的首次同步取代。
api('/api/usage').catch(() => {});
