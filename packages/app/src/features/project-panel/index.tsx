import { SidebarProvider } from "../../components/ui/sidebar";
import { AgentSessionList } from "../agent-session-list";
import { SkillPanel } from "../skill-panel";
import { UserFilePanel } from "../user-file-panel";
import { CustomSidePanel } from "../custom-side-panel";
import { ProjectPanelFooter, type PinToggle } from "./ProjectPanelFooter";

export function ProjectPanel({ pinToggle }: { pinToggle?: PinToggle }) {
  return (
    <aside
      data-project-panel
      className="flex h-full w-72 max-w-[80vw] shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar select-none md:w-65 md:max-w-none"
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <CustomSidePanel>
          <div className="h-full overflow-y-auto overflow-x-hidden">
            <SidebarProvider className="min-h-0 w-full">
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="border-b border-sidebar-border p-2">
                  <AgentSessionList />
                </div>
                <UserFilePanel />
                <SkillPanel />
              </div>
            </SidebarProvider>
          </div>
        </CustomSidePanel>
      </div>
      <ProjectPanelFooter pinToggle={pinToggle} />
    </aside>
  );
}
