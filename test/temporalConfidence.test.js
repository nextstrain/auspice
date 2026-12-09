/**
 * @jest-environment jsdom
 */
import Controls, { getDefaultControlsState } from "../src/reducers/controls";
import { createStateFromQueryOrJSONs } from "../src/actions/recomputeReduxState";
import { CHANGE_DISTANCE_MEASURE } from "../src/actions/types";
import genericMainJson from "./data/generic.json";

function controlsWithConfidence() {
  const state = getDefaultControlsState();
  state.temporalConfidence = { exists: true, display: true, on: true };
  state.distanceMeasure = "num_date";
  state.layout = "rect";
  return state;
}

it("keeps the confidence toggle when branch length leaves time and returns", () => {
  let state = controlsWithConfidence();

  state = Controls(state, { type: CHANGE_DISTANCE_MEASURE, data: "div" });
  expect(state.temporalConfidence.display).toBe(false);
  expect(state.temporalConfidence.on).toBe(true);

  state = Controls(state, { type: CHANGE_DISTANCE_MEASURE, data: "num_date" });
  expect(state.temporalConfidence.display).toBe(true);
  expect(state.temporalConfidence.on).toBe(true);
});

it("keeps ci in the query and the toggle on when time is not selected", () => {
  const state = createStateFromQueryOrJSONs({
    json: JSON.parse(JSON.stringify(genericMainJson)),
    query: { m: "div", ci: "true" },
    dispatch: jest.fn(),
  });

  expect(state.controls.temporalConfidence.display).toBe(false);
  expect(state.controls.temporalConfidence.on).toBe(true);
  expect(state.query.ci).toBe("true");
});
