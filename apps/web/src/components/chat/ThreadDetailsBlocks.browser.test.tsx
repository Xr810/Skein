import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ThreadDetailsBlocks } from "./ThreadDetailsBlocks";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

it("places section dividers on the inner section and removes the compact seam gap between workspace and version control", async () => {
  const style = document.createElement("style");
  style.textContent = `
    [data-thread-details-card] section:has(> div > #thread-details-usage-heading) {
      margin-inline: 9px;
      padding: 9px 0;
      border-top: 1px solid var(--border);
    }
  `;
  document.head.append(style);

  try {
    await using screen = await render(
      <div style={{ width: "15.625rem" }} data-thread-details-card className="border">
        <div className="group/details-items">
          <ThreadDetailsBlocks
            density="compact"
            order={["openIn", "repositories", "usage"]}
            blocks={{
              environment: null,
              workspace: null,
              openIn: (
                <ThreadDetailsControl size="sm" variant="ghost" part="row">
                  Open in Cursor
                </ThreadDetailsControl>
              ),
              scripts: null,
              branch: null,
              git: null,
              repositories: (
                <ThreadDetailsControl size="sm" variant="ghost" part="row">
                  ple-harness
                </ThreadDetailsControl>
              ),
              servers: null,
              automations: null,
              relationships: null,
              tasks: null,
              usage: (
                <ThreadDetailsSection
                  headingId="thread-details-usage-heading"
                  title="Usage limits"
                  showHeading={false}
                >
                  <div>Usage body</div>
                </ThreadDetailsSection>
              ),
              context: null,
              machineLoad: null,
            }}
          />
        </div>
      </div>,
    );

    const [workspaceSection, versionControlSection] = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-thread-details-unit] > section"),
    );
    expect(getComputedStyle(workspaceSection!).paddingBottom).toBe("0px");
    expect(getComputedStyle(versionControlSection!).paddingTop).toBe("0px");

    const usageSection = screen.container
      .querySelector("#thread-details-usage-heading")
      ?.closest("section");
    const usageUnit = usageSection?.closest<HTMLElement>("[data-thread-details-unit]");
    expect(getComputedStyle(usageUnit!).borderTopWidth).toBe("0px");
    expect(getComputedStyle(usageSection!).borderTopWidth).toBe("1px");
  } finally {
    style.remove();
  }
});
