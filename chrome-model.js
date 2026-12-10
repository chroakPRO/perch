"use strict";

// Evaluate only model-picker controls. Conversation text stays in the page.
function pickerState() {
  const trigger = document.querySelector('button[aria-label="Select ChatGPT model"]');
  if (!trigger?.getClientRects().length) return null;
  const position = (element) => {
    const box = element.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const open = trigger.getAttribute("aria-expanded") === "true";
  const menu = document.getElementById(trigger.getAttribute("aria-controls"));
  const options = open ? [...(menu || document).querySelectorAll('[role="menuitemradio"]')]
    .filter((element) => element.getClientRects().length &&
      element.getAttribute("aria-disabled") !== "true")
    .map((element) => ({
      name: element.innerText.trim(),
      selected: element.getAttribute("aria-checked") === "true",
      point: position(element),
    }))
    .filter((option) => option.name) : [];
  const power = open ? (menu || document).querySelector("[data-reasoning-slider]") : null;
  const slider = power && power.querySelector('[role="slider"]');
  const description = power && (power.getAttribute("aria-describedby") || "")
    .split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim())
    .find((text) => /,\s*\d+\s+of\s+\d+/.test(text || ""));
  return {
    open, options, point: position(trigger),
    effort: description?.split(",")[0] || trigger.innerText.trim(),
    power: slider ? {
      min: Number(slider.getAttribute("aria-valuemin")),
      max: Number(slider.getAttribute("aria-valuemax")),
      value: Number(slider.getAttribute("aria-valuenow")),
    } : null,
  };
}

async function selectModel(call, name, effortDirection, probeLevels = false) {
  const read = async () => {
    const result = await call("Runtime.evaluate", {
      expression: `(${pickerState})()`, returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error("Could not read ChatGPT's model controls");
    return result.result?.value ?? null;
  };
  const waitFor = async (condition, message) => {
    const until = Date.now() + 5000;
    do {
      const state = await read();
      if (state && condition(state)) return state;
      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (Date.now() < until);
    throw new Error(message);
  };
  // Positioned mouse events do not reach a minimized window, so controls are
  // activated with in-page events: Radix opens its menu on pointerdown and
  // selects an item on click.
  const toggleMenu = () => call("Runtime.evaluate", {
    expression: `document.querySelector('button[aria-label="Select ChatGPT model"]')?.dispatchEvent(` +
      `new PointerEvent("pointerdown",{bubbles:true,cancelable:true,button:0,buttons:1,pointerType:"mouse",isPrimary:true}))`,
  });
  // Key presses are dispatched in the page for the same reason.
  const pageKey = (selector, key) => call("Runtime.evaluate", {
    expression: `(()=>{const e=document.querySelector(${JSON.stringify(selector)})||document.activeElement||document.body;` +
      `e.focus?.();e.dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(key)},code:${JSON.stringify(key)},bubbles:true,cancelable:true}));` +
      `e.dispatchEvent(new KeyboardEvent("keyup",{key:${JSON.stringify(key)},code:${JSON.stringify(key)},bubbles:true,cancelable:true}))})()`,
  });
  const chooseOption = (label) => call("Runtime.evaluate", {
    expression: `[...document.querySelectorAll('[role="menuitemradio"]')].find((element) => ` +
      `element.getClientRects().length && element.innerText.trim() === ${JSON.stringify(label)})?.click()`,
  });
  const press = async (key, windowsVirtualKeyCode) => {
    for (const type of ["keyDown", "keyUp"]) {
      await call("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode });
    }
  };
  const trigger = await waitFor(() => true, "ChatGPT model picker is unavailable");
  if (!trigger.open) await toggleMenu();
  try {
    let state = await waitFor((value) => value.options.length, "No model choices were visible");
    if (name) {
      const normalize = (label) => label.toLowerCase().replace(/[‐‑–]/g, "-");
      const option = state.options.find((item) => normalize(item.name) === normalize(name));
      if (!option) {
        throw new Error(`Choose an available model: ${state.options.map((item) => item.name).join(", ")}`);
      }
      if (!option.selected) {
        await chooseOption(option.name);
        const afterClick = await waitFor(
          (value) => !value.open || value.options.some((item) => item.name === option.name && item.selected),
          "Chrome did not confirm the model change",
        );
        if (!afterClick.open) await toggleMenu();
        state = await waitFor(
          (value) => value.options.some((item) => item.name === option.name && item.selected),
          "Chrome did not confirm the model change",
        );
      }
    }
    if (effortDirection) {
      const { power } = state;
      if (!power) throw new Error("Thinking effort is unavailable for this model");
      // "lower", "higher", or an absolute slider position such as "2".
      const target = /^\d+$/.test(effortDirection)
        ? Number(effortDirection)
        : power.value + (effortDirection === "lower" ? -1 : 1);
      if (target < power.min || target > power.max) {
        throw new Error(`Thinking effort is already at ${state.effort}`);
      }
      while (state.power.value !== target) {
        const lower = target < state.power.value;
        const expected = state.power.value + (lower ? -1 : 1);
        await pageKey("[data-reasoning-slider]", lower ? "ArrowLeft" : "ArrowRight");
        state = await waitFor(
          (value) => value.power?.value === expected,
          "Chrome did not confirm the effort change",
        );
      }
    }
    let levels = null;
    if (probeLevels && state.power) {
      // Level names are only exposed for the current position. Visit each one,
      // then return to the original level before closing the menu.
      const original = state.power.value;
      const step = async (lower) => {
        const expected = state.power.value + (lower ? -1 : 1);
        await pageKey("[data-reasoning-slider]", lower ? "ArrowLeft" : "ArrowRight");
        state = await waitFor(
          (value) => value.power?.value === expected,
          "Chrome did not confirm the effort change",
        );
      };
      try {
        while (state.power.value > state.power.min) await step(true);
        levels = [state.effort];
        while (state.power.value < state.power.max) {
          await step(false);
          levels.push(state.effort);
        }
      } finally {
        while (state.power && state.power.value > original) await step(true);
        while (state.power && state.power.value < original) await step(false);
      }
    }
    return {
      levels,
      selected: state.options.find((item) => item.selected)?.name ?? null,
      options: state.options.map((item) => item.name),
      effort: state.effort,
      can_lower: !!state.power && state.power.value > state.power.min,
      can_raise: !!state.power && state.power.value < state.power.max,
      power: state.power,
    };
  } finally {
    if (!trigger.open && (await read())?.open) {
      await pageKey("[role=menu]", "Escape");
    }
  }
}

module.exports = { selectModel };
