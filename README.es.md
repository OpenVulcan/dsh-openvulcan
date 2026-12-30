<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="84" />

# OpenVulcan for DeepSeek Harness

**Organiza proyectos, cambia de modelo y de cuenta y añade herramientas de programación a DSH en el escritorio y en la web.**

[![npm](https://img.shields.io/npm/v/dsh-openvulcan)](https://www.npmjs.com/package/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | **Español** | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

[Instalación y actualización](#instalación-y-actualización) · [Grupos de proyectos y temas](#grupos-de-proyectos-y-temas) · [Proveedores y cuentas](#proveedores-y-cuentas) · [Estadísticas de uso](#estadísticas-de-uso) · [VulcanSkills](#vulcanskills) · [Línea de comandos](#línea-de-comandos)

</div>

![Tema oscuro de Vulcan con grupos de proyectos y búsqueda siempre visible](docs/screenshots/workspace.png)

*Las capturas muestran la versión de desarrollo de OpenVulcan en DSH con datos de ejemplo. El paquete publicado en npm puede tener funciones distintas.*

## Instalación y actualización

Necesitas **DSH 0.4.0-rc.1 o posterior**.

Revisamos los cambios de DSH `0.4.0-rc.2` y `0.4.1-alpha.1`. OpenVulcan 0.1.48 usa las nuevas API para autorizar cuentas adicionales de DeepSeek y guardar los archivos multimedia generados. El [registro de compatibilidad](docs/compatibility.md) (en chino) explica cómo elegimos las pruebas según los cambios de DSH.

En la sección de complementos de DSH, selecciona **Agregar complemento** y pega el nombre del paquete. Comprueba el autor y la versión antes de confirmar la instalación.

~~~text
dsh-openvulcan
~~~

Instala solo un paquete. Si ya usas `@openvulcan/dsh-openvulcan`, puedes actualizarlo directamente y conservar tu configuración.

OpenVulcan es un complemento de código abierto. Usa tus cuentas de proveedor sin registrarte en OpenVulcan. Cada proveedor define los modelos disponibles, las cuotas y los precios.

### Conecta tu primer modelo

1. En los ajustes, abre **Biblioteca de modelos → Añadir proveedor**. Si ya tienes el proveedor, elige **Añadir acceso** para otro servicio o **Añadir cuenta** para otra cuenta del mismo servicio.
2. Inicia sesión o introduce una clave de API. Activa un modelo y elige el modelo y la cuenta desde el menú del cuadro de chat.

En la lista de complementos, abre los ajustes de OpenVulcan y mantén activo el componente principal. Puedes activar por separado la gestión de modelos, los grupos de proyectos, las estadísticas de uso, la gestión del archivo, las notificaciones, VulcanSkills, las variables de entorno y el tema Vulcan.

En **Ajustes → Notificaciones**, elige si quieres recibir avisos al finalizar o fallar una respuesta en segundo plano. Pulsa el aviso para volver al chat. Las notificaciones están desactivadas por defecto en cada dispositivo y los títulos se ocultan salvo que elijas mostrarlos.

## Grupos de proyectos y temas

En los ajustes, elige **Grupos de proyectos → Por grupos**. Selecciona varios espacios de trabajo y crea un grupo o arrastra proyectos a un grupo en la barra lateral. Puedes fijar proyectos o grupos completos. Al volver al diseño de DSH se conservan los grupos y el orden. Los archivos permanecen en su sitio.

En el diseño Vulcan, el buscador de proyectos y sesiones siempre está visible bajo el botón de nueva sesión. Los botones de al lado permiten cambiar la vista y añadir espacios de trabajo. Elige un tema en los ajustes generales y cambia el tamaño de letra, el ancho de lectura y el idioma desde la barra superior. También puedes usar los demás componentes con la interfaz original de DSH.

El icono situado encima de Ajustes abre la gestión de modelos. La barra inferior muestra el consumo de la cuenta, los turnos y el uso del contexto. El icono de GitHub abre este repositorio. Si hay una versión compatible en npm, pulsa el aviso de la esquina inferior derecha para revisar la actualización en Complementos.

## Proveedores y cuentas

La biblioteca conserva el catálogo completo. **Solo los modelos de chat activados aparecen en DSH y en los complementos nativos que consultan su lista de modelos.** Define los modelos disponibles para un servicio y ajusta la selección por cuenta.

Gestiona por separado los planes de ChatGPT, la API de OpenAI y las suscripciones a Codex. Cambia de cuenta en el chat y consulta la cuota restante si el proveedor la ofrece. Al ocultar un servicio se conserva la selección de modelos de cada cuenta.

La cuenta de la API de OpenAI también sirve para generar imágenes y transcribir audio. Despliega un modelo de Codex o ChatGPT para elegir Fast o Ultrafast si tu cuenta lo permite. La velocidad predeterminada es la estándar. Aumentarla puede consumir más créditos.

El catálogo es de solo lectura. Los servicios mantenidos por OpenVulcan activan automáticamente los nuevos modelos de chat compatibles. En los ajustes de la entrada puedes desactivar modelos o añadirlos por ID. Las actualizaciones conservan la configuración original y los modelos que desactivaste. Las cuentas de OpenDesign aparecen tras iniciar sesión correctamente.

![Accesos de OpenAI API y Codex con cuotas de ejemplo y plazos de renovación](docs/screenshots/accounts.png)

## Estadísticas de uso

En los ajustes, elige un día del mapa de calor anual para consultar sus solicitudes. Agrupa los datos por modelo, proveedor o cuenta, o combina cuentas del mismo servicio. La estimación usa precios actualizados a diario y tiene en cuenta la longitud del contexto, la franja horaria y la caché. Para los alias puedes elegir un modelo de referencia o definir tarifas propias. Las solicitudes sin precio se excluyen del coste total.

En la gestión del archivo puedes filtrar por proyecto, restaurar conversaciones y revisar las sesiones afectadas antes de eliminarlas definitivamente. El uso se guarda por separado. Desde las estadísticas puedes borrar los registros anteriores a una fecha sin incluir ese día.

![Evolución del uso de tokens, mapa de calor anual y solicitudes recientes](docs/screenshots/usage.png)

## VulcanSkills

El gestor de habilidades viene incluido. Para buscar en el código local, instala [CodeKit](https://github.com/OpenVulcan/vulcanskills-codekit) desde **Ajustes → VulcanSkills → Habilidades oficiales**. Escribe `/codekit` en el chat para cargar la guía y pide un mapa del repositorio o el árbol sintáctico de un archivo.

Para trabajar con documentos locales, instala [Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work) desde la misma lista en DSH para escritorio. Escribe `/vulcan-work` para rellenar formularios PDF, revisar fórmulas de Excel o editar archivos de Word y PowerPoint. Work y CodeKit son opcionales y se actualizan por separado.

Despliega la habilidad para elegir cómo se invoca cada herramienta. En el ejemplo, `repo_map` se invoca directamente. El asistente busca e invoca `ast_tree` cuando lo necesita mediante `vulcan_skills_call`. Los resultados largos incluyen una vista previa y se pueden leer por páginas.

![CodeKit con seis herramientas explícitas y una acción implícita](docs/screenshots/vulcanskills.png)

En **Añadir habilidad** puedes indicar un directorio del equipo que ejecuta DSH, un archivo `.tgz` o una versión concreta con `npm:paquete@versión`. Instala solo habilidades de confianza.

## Herramientas multimodales y búsqueda

Puedes elegir un proveedor distinto para generar imágenes, transcribir audio y buscar en la web sin cambiar de modelo de chat.

En los ajustes multimodales, marca un modelo o establécelo como predeterminado para que la IA pueda usarlo. Los modelos nuevos empiezan desactivados. Puedes elegir varios por tarea y cambiar la cuenta de cada modelo. La búsqueda y la consulta de páginas usan los servicios elegidos en DSH. Las habilidades como `openvulcan-video-gen` consultan automáticamente los modelos seleccionados y el predeterminado para esa tarea. Usa `openvulcan-media-list` para ver toda la selección.

![Tavily como servicio de búsqueda web de DSH](docs/screenshots/multimodal.png)

### Qwen Token Plan

Elige HappyWan o Wan 3.0 para vídeo, Qwen Image 3.0 Pro o Wan 2.7 para imágenes y Qwen Audio para transcripción o síntesis de voz.

![HappyWan como modelo predeterminado entre varios modelos de vídeo de Qwen Token Plan](docs/screenshots/token-plan.png)

### Token Rhythm

Añade una clave API de Token Rhythm a la biblioteca de modelos para usar la misma cuenta en el chat y en la generación de imágenes y vídeos. En los ajustes multimodales, elige Qwen Image o Wan para imágenes y HappyWan o Wan 3.0 para vídeos. Los modelos con la etiqueta Testing pueden requerir permisos adicionales.

![Modelos de chat y herramientas de imagen y vídeo de Token Rhythm](docs/screenshots/tokenrhythm.png)

## Compactación del contexto

Si el modelo admite **1M**, pulsa el anillo de uso y elige **500K** para el chat actual. Al alcanzar 500K, DSH compacta el historial en el siguiente momento seguro. El límite sigue siendo 1M. Puedes definir un valor predeterminado por modelo. El menú solo muestra los umbrales predefinidos o personalizados que caben en la ventana.

![Umbral de 500K para una conversación con una ventana de 1M](docs/screenshots/compaction.png)

## Ámbito de las variables de entorno

Las variables de sesión tienen prioridad sobre las del espacio de trabajo y estas sobre las globales. Introduce los secretos en el cuadro de diálogo específico. La inyección con el nombre original solo afecta a los comandos locales y a las nuevas terminales de herramientas que inicia DSH. El entorno del sistema y del usuario se mantiene intacto. Autoriza solo procesos de confianza, ya que podrán leer el valor original.

![Ámbitos de las variables, valores ocultos y referencia MCP](docs/screenshots/environment.png)

## Línea de comandos

El escritorio y la web usan perfiles independientes. Elige el comando de tu cliente y repítelo para actualizar.

### Desktop

Cierra la aplicación, ejecuta el comando con la CLI de DSH incluida en la versión de escritorio y vuelve a abrir la aplicación.

~~~sh
dsh plugin --profile desktop add "dsh-openvulcan@latest"
~~~

### Web

Detén el servidor web de DSH, instala el complemento y vuelve a iniciar el servidor.

~~~sh
dsh plugin --profile web add dsh-openvulcan
dsh web
~~~

## Documentación y contribuciones

[Guía de uso (chino)](docs/guide.zh-CN.md) · [VulcanSkills y CodeKit (chino)](docs/codekit-and-skills.md) · [Compactación (chino)](docs/context-threshold.md) · [Pruebas de compatibilidad (chino)](docs/compatibility.md) · [Catálogo de modelos firmado](https://github.com/OpenVulcan/openvulcan-models)

Se agradecen las contribuciones de código y traducciones. Al informar de un problema en [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues), indica las versiones de DSH y del complemento, el cliente y los pasos para reproducirlo. Elimina antes las credenciales y los datos personales.

## Licencia

[MIT](LICENSE) · [Avisos de terceros](THIRD_PARTY_NOTICES.md)

Este proyecto autoriza a [DSH Plugin](https://dsh-plugin.org/) a incluir este repositorio en su directorio y mostrar la información del complemento en su sitio web.
