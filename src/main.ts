// Точка входа панели плагина. Полная реализация интерфейса подключается на следующих этапах.
import './ui/app.css';

const root = document.getElementById('app');
if (root) {
  root.textContent = 'Библиография: загрузка интерфейса…';
}
