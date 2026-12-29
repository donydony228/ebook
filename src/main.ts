import './styles/tokens.css';
import './styles/base.css';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('找不到 #app');

// 暫時的首頁；書庫畫面由 TASK-026 取代。
const title = document.createElement('h1');
title.textContent = '電子書';
app.append(title);
