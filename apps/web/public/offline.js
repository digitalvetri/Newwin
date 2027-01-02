// The address on the screen is still the page the person wanted, so loading again opens it.
document.getElementById('again').addEventListener('click', () => location.reload());
window.addEventListener('online', () => location.reload());
