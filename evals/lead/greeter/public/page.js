const form = document.querySelector("form")

const list = document.querySelector("#greetings")

const show = (greeting) => {
  const item = document.createElement("li")
  item.textContent = greeting
  list.append(item)
}

const ask = async (query) => {
  const response = await fetch(`/greeting?${query}`)
  show(await response.text())
}

form.addEventListener("submit", (event) => {
  event.preventDefault()
  const query = new URLSearchParams(new FormData(form))
  let answered = false

  ask(query).then(() => {
    answered = true
  })

  setTimeout(() => {
    if (!answered) ask(query)
  }, 2000)
})
