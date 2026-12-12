// Reusable, dependency-free retrieval quiz. Each fieldset declares its answer and explanation.
for (const form of document.querySelectorAll("form[data-quiz]")) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    let answered = 0;
    let correct = 0;
    for (const fieldset of form.querySelectorAll("fieldset[data-answer]")) {
      const selected = fieldset.querySelector("input:checked");
      const feedback = fieldset.querySelector(".feedback");
      if (!selected) {
        feedback.textContent = "先选一个答案，再提交。";
        feedback.dataset.correct = "false";
        continue;
      }
      answered += 1;
      const isCorrect = selected.value === fieldset.dataset.answer;
      if (isCorrect) correct += 1;
      feedback.dataset.correct = String(isCorrect);
      feedback.textContent = `${isCorrect ? "判断准确。" : "再想一层。"} ${fieldset.dataset.explanation}`;
    }
    const summary = form.querySelector("[data-quiz-summary]");
    if (summary && answered === form.querySelectorAll("fieldset[data-answer]").length) {
      summary.textContent = `本次答对 ${correct} / ${answered}。${correct === answered ? "你已经抓住了“按决策分配注意力，用证据界定完整性”。" : "回到对应代码路径，再试一次。"}`;
    }
  });

  form.addEventListener("change", (event) => {
    const fieldset = event.target.closest("fieldset[data-answer]");
    if (fieldset) {
      const feedback = fieldset.querySelector(".feedback");
      feedback.textContent = "";
      delete feedback.dataset.correct;
    }
  });
}
