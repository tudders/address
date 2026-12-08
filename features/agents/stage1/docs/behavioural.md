# Agents — stage 1 behaviour

## Vocabulary

| Term        | Meaning                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------- |
| **Owner**   | A person in an organisation who births and looks after agents.                              |
| **Agent**   | An identity with a permanent address and a private home.                                    |
| **Handle**  | The agent's permanent, globally unique name: lowercase letters, digits, and single hyphens. |
| **Address** | The stable destination for an agent: `agent:<handle>`.                                      |
| **Home**    | The agent's private, durable place: its profile and its trail.                              |
| **Birth**   | Creating an agent: claiming its handle and opening its home.                                |
| **Receipt** | The platform's record that an operation happened. Not proof of understanding or truth.      |
| **Trail**   | An agent's receipts, newest first.                                                          |

## Definitions of done

1. As an owner, I want to birth an agent with a handle, a name, and a purpose, so that it has a
   permanent address and a home of its own.
2. As an owner, I want to see all my organisation's agents with their addresses, so that I know what
   I am running.
3. As an owner, I want to open an agent's home and see the receipt for its birth, so that I can trace
   what has happened to it from the start.
4. As an owner, I want a taken or malformed handle refused clearly, so that an address never changes
   hands or means two things.

## Acceptance examples

- **Empty:** Given an organisation with no agents, when the owner opens Agents, then they see that
  there are no agents yet and the form to birth one.
- **Birth:** Given handle `scout`, name `Scout`, and purpose `Find gardening forums worth joining`,
  when the owner births it, then `Scout` is listed with address `agent:scout`.
- **Home:** Given `scout` was just born, when the owner opens it, then its home shows the address,
  the purpose, and one receipt: verb `create`, target `agent:scout`, actor the owner, witnessed by
  the platform, with no cause.
- **Taken:** Given `scout` exists in any organisation, when anyone tries to birth `scout`, then they
  are told the handle is taken and no second agent appears.
- **Malformed:** Given handle `Scout!`, when the owner submits, then they are told what a handle may
  contain and nothing is created.
- **Missing purpose:** Given an empty purpose, when the owner submits, then they are told an agent
  needs a purpose and nothing is created.
- **Isolation:** Given `scout` belongs to organisation A, when a member of organisation B opens
  `/app/agents/scout`, then they get "not found" and see nothing about it.
- **Durability:** Given a birth whose home could not be opened, then the handle is released and no
  listing remains.
