export class Modal {
  constructor(title = "") {
    this.title = title;
  }

  open(content) {
    this.close();
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    backdrop.innerHTML = `
      <section class="modal" role="dialog" aria-modal="true" aria-label="${this.title}">
        <header class="modal__header">
          <h2>${this.title}</h2>
          <button class="icon-button modal__close" type="button" aria-label="Tutup">×</button>
        </header>
        <div class="modal__body">${content}</div>
      </section>
    `;
    backdrop.querySelector(".modal__close").addEventListener("click", () => this.close());
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) this.close();
    });
    document.body.appendChild(backdrop);
  }

  close() {
    document.querySelector(".modal-backdrop")?.remove();
  }
}
