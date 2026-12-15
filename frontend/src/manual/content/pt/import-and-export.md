Os seus dados pertencem-lhe. Pode transferi-los a qualquer momento como folha de cálculo e importar culturas a partir de folhas de cálculo.

## Exportar tabelas

A maioria das páginas tem um botão **Exportar tabela** junto à tabela:

1. Escolha **Exportar tabela**.
2. Escolha o âmbito: **Vista atual (filtrada)** ou **Todos os registos desta tabela**.
3. Escolha o formato: OpenDocument (.ods), Excel (.xlsx) ou CSV.

Pode exportar, entre outros, séries, áreas de cultivo, explorações, culturas, colheitas, tarefas, fornecedores e as necessidades de sementes e de plantas de viveiro. Os cabeçalhos das colunas e as datas seguem o idioma da aplicação. O nome do ficheiro começa pelo nome do projeto e termina com a data da exportação.

## Exportar e importar áreas de cultivo

Na página **Áreas de cultivo**, pode exportar explorações, parcelas e canteiros em **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** ou **JSON**, e voltar a importá-los:

1. Escolha **Importar áreas de cultivo** junto à tabela (ou no menu da área de trabalho no telemóvel).
2. Se necessário, transfira um modelo com exemplos (**ODS**, **XLSX**, **CSV** ou **JSON**) e edite-o no LibreOffice, Excel ou num editor de texto.
3. Escolha o ficheiro. Explorações, parcelas e canteiros podem surgir em qualquer ordem; condições de local vazias mantêm-se herdadas.
4. A pré-visualização apresenta o projeto de destino, a época efetiva, as novas áreas, os registos inalterados ignorados e eventuais conflitos ou erros. Confirme com **Importar**.

As áreas existentes inalteradas são ignoradas; diferenças são apresentadas como conflitos e nunca substituídas. Uma importação concluída pode ser anulada num único passo através do **Histórico do projeto**.

Um novo projeto traz uma exploração vazia com o nome do projeto. Se o ficheiro trouxer as suas próprias explorações e essa exploração nunca tiver sido utilizada, a pré-visualização mostra uma caixa de seleção (assinalada por predefinição): «A exploração vazia «…» será substituída pelas explorações do ficheiro.» Desassinale-a para manter a exploração. A substituição faz parte da importação e é anulada em conjunto com ela.

## Exportar e importar planos de cultivo

Na página **Planos de cultivo** pode exportar a vista atual, a época ativa ou todas as épocas em **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** ou **JSON**, e voltar a importá-las:

1. Escolha **Importar planos de cultivo** junto à tabela (ou diretamente no estado vazio).
2. Se precisar, transfira um modelo com exemplos (**ODS**, **XLSX**, **CSV** ou **JSON**) e edite-o no LibreOffice, Excel ou num editor de texto. Os cabeçalhos são reconhecidos em todos os idiomas suportados.
3. Selecione o ficheiro. Sem coluna de época, todas as linhas vão para a época ativa; com coluna de época, são agrupadas por época. As épocas em falta só são criadas após confirmação explícita.
4. Resolva culturas ou canteiros desconhecidos ou ambíguos diretamente na pré-visualização (escolher destino ou ignorar linhas); cada escolha aplica-se a todas as linhas com o mesmo valor de origem. Os erros bloqueiam apenas a respetiva linha.

As linhas históricas (épocas passadas ou apenas datas reais) são importadas como histórico: não geram **tarefas em aberto** nem **necessidades de sementes ou plantas jovens**, e os avisos de rotação ou capacidade ficam apenas como informação. Os duplicados (mesma época, cultura, canteiro e data de plantação) são ignorados. Uma importação confirmada pode ser anulada num único passo no **Histórico do projeto**, incluindo as épocas criadas.

## Exportar culturas

Em **Culturas → Importar/Exportar** exporta a cultura atual ou todas as culturas:

- **Excel**, **OpenDocument** ou **CSV (.zip)** para editar numa folha de cálculo.
- **JSON** para trocar dados de culturas entre projetos sem perdas.

## Importar culturas

1. Abra **Culturas → Importar/Exportar** e escolha **Importar de ficheiro**.
2. Se necessário, transfira o modelo, substitua as linhas de exemplo e preencha-o no LibreOffice, no Excel ou noutra folha de cálculo.
3. Escolha o ficheiro. São suportados OpenDocument (.ods), Excel (.xlsx), CSV (.csv ou .zip) e JSON.
4. A pré-visualização mostra como cada valor foi interpretado. Depois, inicie a importação com **Iniciar importação**.

As linhas repetidas com o mesmo nome e variedade são ignoradas; conta apenas a primeira linha.

## Transferir todos os dados

Em **Definições da conta → Privacidade e exportação de dados**, **Transferir os meus dados** transfere uma cópia dos dados da conta, dos projetos e da biblioteca de culturas como ficheiro JSON.

## Interface de programação

O OpenFarmPlanner tem uma API documentada. Crie uma chave de acesso própria para scripts, automatizações e agentes de IA em **Definições da conta → Acesso à API**.

### Ligar clientes de IA externos através de MCP

É possível ligar clientes de IA externos compatíveis (como ChatGPT, Claude ou outros clientes MCP) a um único projeto através do ponto de acesso MCP remoto (`/api/mcp`). A autenticação utiliza OAuth 2.1 com consentimento explícito para um projeto e nível de permissões (**Leitura**, **Leitura e escrita** ou **Leitura, escrita e eliminação**); os clientes compatíveis também podem autenticar-se com um token de API de projeto.

Os dados do projeto selecionado são transferidos para o cliente de IA externo dentro das permissões concedidas. Qualquer ligação MCP ou token de API pode ser terminado de imediato em **Definições da conta → Acesso à API** com **Revogar**.
