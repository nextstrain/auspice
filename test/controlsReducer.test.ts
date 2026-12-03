/** @jest-environment jsdom */
import {
  configureStore,
  type AnyAction,
  type EnhancedStore,
  type MiddlewareArray,
  type ThunkMiddleware,
} from "@reduxjs/toolkit";
import Controls, { getDefaultControlsState, type ControlsState } from "../src/reducers/controls";
import { changeLayout } from "../src/actions/layout.js";

interface TestState {
  controls: ControlsState;
  metadata: { colorings: Record<string, unknown> };
  tree: Record<string, unknown>;
}

type TestStore = EnhancedStore<
  TestState,
  AnyAction,
  MiddlewareArray<[ThunkMiddleware<TestState, AnyAction>]>
>;

describe("Controls reducer and changeLayout thunk temporalConfidence display", () => {
  const createTestStore = (overrides: Partial<ControlsState> = {}): TestStore =>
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
