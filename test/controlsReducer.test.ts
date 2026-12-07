/** @jest-environment jsdom */
import { configureStore } from "@reduxjs/toolkit";
import Controls, { getDefaultControlsState, type ControlsState } from "../src/reducers/controls";
import { changeLayout } from "../src/actions/layout.js";

describe("Controls reducer and changeLayout thunk temporalConfidence display", () => {
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the inferred store type is used via `ReturnType<typeof createTestStore>` below
  const createTestStore = (overrides: Partial<ControlsState> = {}) =>
    configureStore({
      reducer: {
        controls: Controls,
        metadata: (state: { colorings: Record<string, unknown> } = { colorings: {} }) => state,
        tree: (state: Record<string, unknown> = {}) => state,
      },
      middleware: (getDefaultMiddleware) =>
        getDefaultMiddleware({ serializableCheck: false, immutableCheck: false }),
      preloadedState: {
        controls: {
          ...getDefaultControlsState(),
          layout: "rect",
          distanceMeasure: "num_date",
          temporalConfidence: { exists: true, display: true, on: true },
          ...overrides,
        },
      },
    });

  type TestStore = ReturnType<typeof createTestStore>;

  const dispatchChangeLayout = (store: TestStore, layout: ControlsState["layout"]): void => {
    store.dispatch(
      changeLayout({
        layout,
        showBranches: undefined,
        showRegression: undefined,
        x: undefined,
        xLabel: undefined,
        y: undefined,
        yLabel: undefined,
      })
    );
  };

  test("restores temporalConfidence.display when returning to rect layout", () => {
    const store = createTestStore();

    dispatchChangeLayout(store, "clock");
    expect(store.getState().controls.layout).toBe("clock");
    expect(store.getState().controls.temporalConfidence).toEqual({
      exists: true,
      display: false,
      on: false,
    });

    dispatchChangeLayout(store, "rect");
    expect(store.getState().controls.layout).toBe("rect");
    expect(store.getState().controls.temporalConfidence).toEqual({
      exists: true,
      display: true,
      on: false,
    });
  });

  test("keeps temporalConfidence.display false when distanceMeasure is div or confidence does not exist", () => {
    const divStore = createTestStore({ distanceMeasure: "div", layout: "clock" });
    dispatchChangeLayout(divStore, "rect");
    expect(divStore.getState().controls.layout).toBe("rect");
    expect(divStore.getState().controls.temporalConfidence.display).toBe(false);

    const noConfidenceStore = createTestStore({
      layout: "clock",
      temporalConfidence: { exists: false, display: false, on: false },
    });
    dispatchChangeLayout(noConfidenceStore, "rect");
    expect(noConfidenceStore.getState().controls.layout).toBe("rect");
    expect(noConfidenceStore.getState().controls.temporalConfidence.display).toBe(false);
  });
});
