test("on fresh load, seeded habits are rendered correctly", async function () {
  const tbody = document.getElementById("habitsTableBody");
  expect(tbody.children.length).toBeGreaterThan(0);
  expect(tbody.children.length).toBe(3);
});

test("user can add a new habit with name and weekly goal via form", async function () {
  const nameInput = document.getElementById("habitName");
  const goalInput = document.getElementById("habitGoal");
  const form = document.getElementById("addHabitForm");

  nameInput.value = "Test Habit";
  goalInput.value = "4";
  form.dispatchEvent(new SubmitEvent("submit", { cancelable: true, bubbles: true }));

  const tbody = document.getElementById("habitsTableBody");
  expect(tbody.children.length).toBe(4);
  const lastRow = tbody.lastElementChild;
  expect(lastRow.querySelector(".habit-name").textContent).toContain("Test Habit");
  expect(lastRow.querySelector(".habit-goal").textContent).toContain("4");
});

test("clicking a day toggle updates its state and progress", async function () {
  const tbody = document.getElementById("habitsTableBody");
  const firstRow = tbody.firstElementChild;
  const dayToggle = firstRow.querySelector(".day-toggle");
  
  const initiallyChecked = dayToggle.classList.contains("checked");
  dayToggle.click();

  const updatedToggle = tbody.firstElementChild.querySelector(".day-toggle");
  expect(updatedToggle.classList.contains("checked")).toBe(!initiallyChecked);
});

test("user can delete any habit", async function () {
  const tbody = document.getElementById("habitsTableBody");
  const initialCount = tbody.children.length;
  expect(initialCount).toBeGreaterThan(0);

  const deleteBtn = tbody.firstElementChild.querySelector(".delete-btn");
  deleteBtn.click();

  expect(tbody.children.length).toBe(initialCount - 1);
});

test("form validation shows inline error message for invalid input", async function () {
  const nameInput = document.getElementById("habitName");
  const goalInput = document.getElementById("habitGoal");
  const form = document.getElementById("addHabitForm");
  const nameError = document.getElementById("nameError");
  const goalError = document.getElementById("goalError");

  nameInput.value = "";
  goalInput.value = "8";
  form.dispatchEvent(new SubmitEvent("submit", { cancelable: true, bubbles: true }));

  expect(nameError.classList.contains("visible")).toBeTruthy();
  expect(goalError.classList.contains("visible")).toBeTruthy();
});

test("all state changes persist across page reloads via localStorage", async function () {
  const nameInput = document.getElementById("habitName");
  const goalInput = document.getElementById("habitGoal");
  const form = document.getElementById("addHabitForm");

  nameInput.value = "Persistent Habit";
  goalInput.value = "2";
  form.dispatchEvent(new SubmitEvent("submit", { cancelable: true, bubbles: true }));

  const countBeforeReload = document.getElementById("habitsTableBody").children.length;

  // Simulate page reload by calling loadState and render
  loadState();
  render();

  const countAfterReload = document.getElementById("habitsTableBody").children.length;
  expect(countAfterReload).toBe(countBeforeReload);
  expect(document.getElementById("habitsTableBody").lastElementChild.querySelector(".habit-name").textContent).toContain("Persistent Habit");
});