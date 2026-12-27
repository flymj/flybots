const menu = document.getElementById("menu")
const links = document.getElementById("navigation")

function setMenu(open) {
  if (!menu || !links) return
  menu.setAttribute("aria-expanded", String(open))
  menu.setAttribute("aria-label", open ? "关闭导航" : "打开导航")
  links.classList.toggle("expanded", open)
}

if (menu && links) {
  menu.addEventListener("click", () => setMenu(menu.getAttribute("aria-expanded") !== "true"))
  document.addEventListener("click", event => {
    if (!menu.contains(event.target)) setMenu(false)
  })
  document.addEventListener("focusin", event => {
    if (!event.target.closest(".nav")) setMenu(false)
  })
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && menu.getAttribute("aria-expanded") === "true") {
      setMenu(false)
      menu.focus()
    }
  })
}

for (const dialog of document.querySelectorAll("dialog")) {
  dialog.querySelector(".close")?.addEventListener("click", () => dialog.close())
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return
    const rect = dialog.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dialog.close()
  })
}
for (const button of document.querySelectorAll("[data-preview]")) {
  button.addEventListener("click", () => document.getElementById(button.dataset.preview)?.showModal())
}

const movie = document.getElementById("film")
if (movie) {
  const video = movie.querySelector("video")
  const fallback = movie.querySelector(".video-error")
  for (const link of document.querySelectorAll("[data-watch]")) {
    link.addEventListener("click", event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !movie.showModal) return
      event.preventDefault()
      if (fallback) fallback.hidden = true
      movie.showModal()
      if (video) {
        video.currentTime = Number(link.dataset.watch)
        video.play().catch(error => {
          if (error.name !== "AbortError" && error.name !== "NotAllowedError" && fallback) fallback.hidden = false
        })
      }
    })
  }
  movie.addEventListener("close", () => video?.pause())
  video?.addEventListener("error", () => { if (fallback) fallback.hidden = false })
}

const steps = document.querySelectorAll(".stages details")
for (const step of steps) {
  step.addEventListener("toggle", () => {
    if (!step.open) return
    for (const other of steps) {
      if (step !== other) other.open = false
      const scene = other.dataset.scene
      if (scene) {
        const el = document.getElementById(scene)
        if (el) el.hidden = step !== other
      }
    }
    const sample = document.getElementById("sample")
    if (sample && step.dataset.scene) sample.hidden = step.dataset.scene !== "invite"
  })
}
